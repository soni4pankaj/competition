const path = require('path');
require('dotenv').config({ path: path.join(__dirname, 'atlas-credentials.env') });

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const fs = require('fs');
const os = require('os');
const mongoose = require('mongoose');
const multer = require('multer');
const XLSX = require('xlsx');
const session = require('express-session');

// Import Mongoose Models & Routes
const User = require('./models/User');
const Question = require('./models/Question');
const Chapter = require('./models/Chapter');
const Participant = require('./models/Participant');
const ParticipantProgress = require('./models/ParticipantProgress');
const adminRoutes = require('./routes/admin');
const chapterRoutes = require('./routes/chapters');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const upload = multer({ storage: multer.memoryStorage() });

// Teacher Permission LOGIC

const VALID_TEACHER_PERMISSIONS = ['nil', 'edit', 'delete', 'all'];

function normalizeTeacherPermission(perm) {
  const val = String(perm || 'nil').trim().toLowerCase();
  return VALID_TEACHER_PERMISSIONS.includes(val) ? val : 'nil';
}



function hasTeacherPermission(req, requiredLevel) {
  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'teacher') return false;

  const perm = normalizeTeacherPermission(user.teacherPermission);
  if (requiredLevel === 'edit') return perm === 'edit' || perm === 'all';
  if (requiredLevel === 'delete') return perm === 'delete' || perm === 'all';
  return false;
}




// Logic ended


// Official NEET Marking Scheme Constants
const NEET_MARKS_CORRECT = 4;
const NEET_MARKS_WRONG = -1;
const NEET_MARKS_UNANSWERED = 0;

// Middleware & Sessions
if (!process.env.SESSION_SECRET) {
  console.error('❌ Missing SESSION_SECRET in environment configuration.');
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 8
  }
}));

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/images', express.static(path.join(__dirname, 'images')));
app.use('/sounds', express.static(path.join(__dirname, 'sounds')));

// Mount Routers
app.use('/api/admin', adminRoutes);
app.use('/api/chapters', chapterRoutes);


const rooms = {};
const DISCONNECT_GRACE_MS = 45000;

// Helper: Get local IP
function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

function normalizeParticipantName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Helper: Persist a participant's completed quiz/chapter attempt in MongoDB
async function saveParticipantAttempt(room, player) {
  if (!room || !player || player.attemptSaved) return;

  const cleanName = normalizeParticipantName(player.name);
  const cleanPin = String(player.pin || '').trim();
  if (!cleanName || !/^\d{4}$/.test(cleanPin)) return;

  player.attemptSaved = true;

  const totalQuestions = Array.isArray(room.questions) ? room.questions.length : 0;
  const correctCount = player.correctCount || 0;
  const wrongCount = player.wrongCount || 0;
  const unansweredCount = Math.max(0, totalQuestions - (correctCount + wrongCount));

  const attemptDoc = {
    roomId: room.roomId || '',
    category: room.category || 'default',
    chapterId: room.chapterId || '',
    mode: room.mode || 'rapid',
    score: player.score || 0,
    totalQuestions,
    correctCount,
    wrongCount,
    unansweredCount,
    timeTaken: player.totalTime || 0,
    completedAt: new Date()
  };

  try {
    await ParticipantProgress.findOneAndUpdate(
      { nameKey: cleanName.toLowerCase(), pin: cleanPin },
      {
        $setOnInsert: {
          name: cleanName,
          nameKey: cleanName.toLowerCase(),
          pin: cleanPin
        },
        $push: { attempts: attemptDoc }
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    player.attemptSaved = false;
    console.error('Failed to save participant progress:', err);
  }
}

// Helper: Active (non-disconnected) players in a room
function getActivePlayersList(room) {
  if (!room || !room.players) return [];
  return Object.values(room.players).filter(p => !p.disconnected);
}

// Helper: Leaderboard sorting (Highest NEET score first; faster time breaks ties)
function getSortedLeaderboard(room, { activeOnly = false } = {}) {
  if (!room || !room.players) return [];
  const list = activeOnly ? getActivePlayersList(room) : Object.values(room.players);
  return list.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return (a.totalTime || 0) - (b.totalTime || 0);
  });
}

// Helper: Clear all active timers/timeouts on a specific room
function clearRoomTimers(room) {
  if (!room) return;
  if (room.questionTimer) {
    clearInterval(room.questionTimer);
    room.questionTimer = null;
  }
  if (room.nextQuestionTimeout) {
    clearTimeout(room.nextQuestionTimeout);
    room.nextQuestionTimeout = null;
  }
  if (room.readingTimeout) {
    clearTimeout(room.readingTimeout);
    room.readingTimeout = null;
  }
}

function clearRoomDisconnectTimers(room) {
  if (!room || !room.disconnectTimers) return;
  for (const timerId of Object.values(room.disconnectTimers)) {
    clearTimeout(timerId);
  }
  room.disconnectTimers = {};
}

// Helper: Attach or re-attach a socket player cleanly to a room
function attachPlayerToRoom(socket, roomId, name, pin = '') {
  const room = rooms[roomId];
  if (!room) return null;

  const cleanName = normalizeParticipantName(name);
  const cleanPin = String(pin || '').trim();

  socket.join(roomId);
  socket.data.roomId = roomId;
  socket.data.playerName = cleanName;
  socket.data.playerPin = cleanPin;

  if (!room.players) room.players = {};
  if (!room.disconnectTimers) room.disconnectTimers = {};

  if (room.disconnectTimers[socket.id]) {
    clearTimeout(room.disconnectTimers[socket.id]);
    delete room.disconnectTimers[socket.id];
  }

  // Reconnect/rejoin by same player name: preserve score/totalTime/pin and replace stale socket entry
  const existingByName = Object.values(room.players).find(
    p => p.id !== socket.id && p.name.toLowerCase() === cleanName.toLowerCase()
  );

  if (existingByName) {
    if (room.disconnectTimers[existingByName.id]) {
      clearTimeout(room.disconnectTimers[existingByName.id]);
      delete room.disconnectTimers[existingByName.id];
    }
    const preservedScore = existingByName.score || 0;
    const preservedTime = existingByName.totalTime || 0;
    const preservedPin = cleanPin || existingByName.pin || '';
    const preservedCorrect = existingByName.correctCount || 0;
    const preservedWrong = existingByName.wrongCount || 0;
    const preservedSaved = Boolean(existingByName.attemptSaved);

    delete room.players[existingByName.id];
    if (room.answeredParticipants) {
      room.answeredParticipants.delete(existingByName.id);
    }
    room.players[socket.id] = {
      id: socket.id,
      name: cleanName,
      pin: preservedPin,
      score: preservedScore,
      totalTime: preservedTime,
      correctCount: preservedCorrect,
      wrongCount: preservedWrong,
      attemptSaved: preservedSaved,
      disconnected: false
    };
  } else if (!room.players[socket.id]) {
    room.players[socket.id] = {
      id: socket.id,
      name: cleanName,
      pin: cleanPin,
      score: 0,
      totalTime: 0,
      correctCount: 0,
      wrongCount: 0,
      attemptSaved: false,
      disconnected: false
    };
  } else {
    room.players[socket.id].name = cleanName;
    if (cleanPin) room.players[socket.id].pin = cleanPin;
    room.players[socket.id].disconnected = false;
  }

  return room;
}

// Helper: Sync a late-joining or reconnecting participant to current room state
function syncPlayerToCurrentRoomState(socket, room) {
  if (!socket || !room) return;

  if (room.status === 'reading' && (room.mode === 'chapter_rapid' || room.mode === 'chapter_paper')) {
    socket.emit('start_reading_phase', {
      chapterText: room.chapterText,
      readingTime: 300
    });
    return;
  }

  if (room.status === 'active') {
    if (room.mode === 'rapid' || room.mode === 'chapter_rapid') {
      const idx = room.currentQuestionIndex > 0 ? room.currentQuestionIndex - 1 : 0;
      const q = room.questions && room.questions[idx];
      if (q) {
        socket.emit('next_rapid_question', {
          questionIndex: idx + 1,
          total: room.questions.length,
          question: q.question || q.questionText,
          options: q.options
        });
      }
    } else if (room.mode === 'paper' || room.mode === 'chapter_paper') {
      const formattedQuestions = (room.questions || []).map(q => ({
        question: q.question || q.questionText,
        options: q.options,
        answer: q.answer !== undefined ? q.answer : q.correctAnswer
      }));

      socket.emit('display_paper_quiz', {
        questions: formattedQuestions,
        totalQuestions: (room.questions || []).length
      });
    }
  }
}

// --- AUTHENTICATION GATEKEEPERS ---
function requireTeacherAuth(req, res, next) {
  if (req.session && req.session.user && (req.session.user.role === 'teacher' || req.session.user.role === 'admin')) {
    return next();
  }
  return res.redirect('/login');
}

function requireAuth(req, res, next) {
  if (req.session && req.session.user) {
    return next();
  }
  return res.status(401).json({ success: false, message: 'Not authenticated' });
}

function requireAdmin(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }
  if (req.session.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Admin access required' });
  }
  return next();
}

function requireTeacherPermission(requiredLevel) {
  return (req, res, next) => {
    if (!req.session || !req.session.user) {
      return res.status(401).json({ success: false, message: 'Not authenticated' });
    }
    if (!hasTeacherPermission(req, requiredLevel)) {
      return res.status(403).json({
        success: false,
        message: `Insufficient permission (${requiredLevel} required)`
      });
    }
    return next();
  };
}



// --- REST API ENDPOINTS ---

// Public Pages
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

app.get('/participant.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'participant.html'));
});

app.get('/participant', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'participant.html'));
});

// Participant Login Check or First-Time Registration (name, pin, email)
app.post('/api/participants/check-or-register', async (req, res) => {
  try {
    const cleanName = normalizeParticipantName(req.body.name);
    const cleanPin = String(req.body.pin || '').trim();
    const cleanEmail = String(req.body.email || '').trim().toLowerCase();

    if (!cleanName) {
      return res.status(400).json({
        success: false,
        message: 'Please enter your full name.'
      });
    }

    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid 4-digit PIN.'
      });
    }

    const nameRegex = new RegExp(`^${escapeRegex(cleanName)}$`, 'i');

    // 1. Check if the username exists in Participant collection first
    const existingParticipant = await Participant.findOne({ name: nameRegex });

    if (existingParticipant) {
      if (existingParticipant.pin !== cleanPin) {
        return res.status(401).json({
          success: false,
          wrongPin: true,
          requiresEmail: false,
          message: 'Wrong pin entered. If you forgot the pin, use link below to get your pin via email.'
        });
      }

      return res.json({
        success: true,
        exists: true,
        isNewParticipant: false,
        participant: {
          id: existingParticipant._id,
          name: existingParticipant.name,
          pin: existingParticipant.pin,
          email: existingParticipant.email
        }
      });
    }

    // 2. Username not found in database -> New user flow
    if (!cleanEmail) {
      return res.json({
        success: true,
        exists: false,
        requiresEmail: true,
        message: 'New user found. Please enter your email address to complete registration.'
      });
    }

    // 3. Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        requiresEmail: true,
        message: 'Please enter a valid email address.'
      });
    }

    // 4. Prevent duplicate email registration
    const emailExists = await Participant.findOne({ email: cleanEmail });
    if (emailExists) {
      return res.status(409).json({
        success: false,
        requiresEmail: true,
        message: 'This email is already registered. Please log in with your registered name and PIN instead.'
      });
    }

    // 5. Save new Participant record with name, pin, and unique email
    const createdParticipant = await Participant.create({
      name: cleanName,
      pin: cleanPin,
      email: cleanEmail
    });

    return res.status(201).json({
      success: true,
      exists: false,
      isNewParticipant: true,
      participant: {
        id: createdParticipant._id,
        name: createdParticipant.name,
        pin: createdParticipant.pin,
        email: createdParticipant.email
      }
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const dupField = err.keyPattern && err.keyPattern.email ? 'email' : 'name and PIN';
      return res.status(409).json({
        success: false,
        requiresEmail: dupField === 'email',
        message: dupField === 'email'
          ? 'This email is already registered. Please log in with your registered name and PIN instead.'
          : 'This name and PIN combination is already registered.'
      });
    }
    console.error('Error in check-or-register:', err);
    return res.status(500).json({
      success: false,
      message: 'Server error while checking or registering participant.'
    });
  }
});

// Participant Progress History Lookup by Name + 4-Digit PIN
app.get('/api/participants/progress', async (req, res) => {
  try {
    const cleanName = normalizeParticipantName(req.query.name);
    const cleanPin = String(req.query.pin || '').trim();

    if (!cleanName || !/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({
        success: false,
        message: 'Valid participant name and 4-digit PIN are required.'
      });
    }

    const record = await ParticipantProgress.findOne({
      nameKey: cleanName.toLowerCase(),
      pin: cleanPin
    });

    if (!record || !Array.isArray(record.attempts) || record.attempts.length === 0) {
      return res.json({
        success: true,
        progress: record ? { name: record.name, pin: record.pin, totalAttempts: 0 } : null,
        attempts: [],
        chapterSummary: [],
        weakChapters: []
      });
    }

    const sortedAttempts = [...record.attempts].sort(
      (a, b) => new Date(b.completedAt) - new Date(a.completedAt)
    );

    const chapterMap = new Map();
    for (const att of sortedAttempts) {
      const chapKey = att.chapterId || 'general';
      const groupKey = `${att.category || 'default'}::${chapKey}`;

      if (!chapterMap.has(groupKey)) {
        chapterMap.set(groupKey, {
          category: att.category || 'default',
          chapterId: att.chapterId || '',
          chapterTitle: att.chapterId || 'General Assessment',
          attemptsCount: 0,
          totalScore: 0,
          maxPossibleScore: 0,
          totalQuestions: 0,
          correctCount: 0,
          wrongCount: 0,
          unansweredCount: 0,
          latestScore: att.score || 0,
          latestAttemptAt: att.completedAt
        });
      }

      const entry = chapterMap.get(groupKey);
      const qCount = att.totalQuestions || 0;
      entry.attemptsCount += 1;
      entry.totalScore += att.score || 0;
      entry.maxPossibleScore += qCount * NEET_MARKS_CORRECT;
      entry.totalQuestions += qCount;
      entry.correctCount += att.correctCount || 0;
      entry.wrongCount += att.wrongCount || 0;
      entry.unansweredCount += att.unansweredCount || 0;
    }

    const chapterIds = Array.from(
      new Set(sortedAttempts.map(a => a.chapterId).filter(Boolean))
    );
    if (chapterIds.length > 0) {
      const chapters = await Chapter.find({ chapterId: { $in: chapterIds } });
      const titleById = new Map(chapters.map(c => [c.chapterId, c.title]));
      for (const entry of chapterMap.values()) {
        if (entry.chapterId && titleById.has(entry.chapterId)) {
          entry.chapterTitle = titleById.get(entry.chapterId);
        }
      }
    }

    const chapterSummary = Array.from(chapterMap.values()).map(entry => {
      const accuracyPct = entry.totalQuestions > 0
        ? Math.round((entry.correctCount / entry.totalQuestions) * 100)
        : 0;
      const scorePct = entry.maxPossibleScore > 0
        ? Math.max(0, Math.round((entry.totalScore / entry.maxPossibleScore) * 100))
        : 0;

      const isWeak = entry.chapterId
        ? (accuracyPct < 60 || scorePct < 50)
        : false;

      return {
        ...entry,
        accuracyPct,
        scorePct,
        isWeak
      };
    });

    const weakChapters = chapterSummary
      .filter(item => item.isWeak)
      .sort((a, b) => a.accuracyPct - b.accuracyPct || a.scorePct - b.scorePct);

    const overallQuestions = chapterSummary.reduce((sum, c) => sum + c.totalQuestions, 0);
    const overallCorrect = chapterSummary.reduce((sum, c) => sum + c.correctCount, 0);
    const overallAccuracyPct = overallQuestions > 0
      ? Math.round((overallCorrect / overallQuestions) * 100)
      : 0;

    return res.json({
      success: true,
      progress: {
        name: record.name,
        pin: record.pin,
        totalAttempts: sortedAttempts.length,
        overallAccuracyPct
      },
      attempts: sortedAttempts,
      chapterSummary,
      weakChapters
    });
  } catch (err) {
    console.error('Error fetching participant progress:', err);
    return res.status(500).json({ success: false, message: 'Failed to load participant progress.' });
  }
});

// Protected Teacher Dashboard
app.get('/teacher-dashboard', requireTeacherAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'teacher.html'));
});

// Current User Session (refreshed from MongoDB so permission edits take effect immediately)
app.get('/api/current-user', async (req, res) => {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }
  try {
    const dbUser = await User.findById(req.session.user.id, '-password').lean();
    if (!dbUser) {
      return res.status(401).json({ success: false, message: 'User not found' });
    }
    const freshUser = {
      id: dbUser._id,
      username: dbUser.username,
      role: dbUser.role,
      assignedTopics: dbUser.assignedTopics && dbUser.assignedTopics.length > 0 ? dbUser.assignedTopics : ['default'],
      teacherPermission: normalizeTeacherPermission(dbUser.teacherPermission)
    };
    req.session.user = freshUser;
    return res.json({ success: true, user: freshUser });
  } catch (err) {
    console.error('GET /api/current-user error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load current user' });
  }
});

// User Login Route
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  try {
    const user = await User.findOne({ username, password });
    if (!user) {
      return res.json({ success: false, message: 'Invalid credentials' });
    }

    req.session.user = {
      id: user._id,
      username: user.username,
      role: user.role,
      assignedTopics: user.assignedTopics && user.assignedTopics.length > 0 ? user.assignedTopics : ['default'],
      teacherPermission: normalizeTeacherPermission(user.teacherPermission)
    };

    res.json({ success: true, user: req.session.user });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

//Logout handler

app.post('/api/logout', (req, res) => {
  if (!req.session) {
    res.clearCookie('connect.sid');
    return res.json({ success: true });
  }

  req.session.destroy((err) => {
    if (err) {
      console.error('Logout session destroy error:', err);
      return res.status(500).json({ success: false, message: 'Failed to log out.' });
    }
    res.clearCookie('connect.sid');
    return res.json({ success: true });
  });
});



// Admin User Management API Routes
app.get('/api/admin/users', async (req, res) => {
  try {
    const users = await User.find({}, '-password');
    res.json({ success: true, users });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch users' });
  }
});

app.post('/api/admin/users', async (req, res) => {
  const { username, password, role, assignedTopics, assignedQuiz, teacherPermission } = req.body;
  try {
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required.' });
    }

    let topicsArray = assignedTopics;
    if (typeof assignedTopics === 'string') {
      topicsArray = assignedTopics.split(',').map(t => t.trim()).filter(Boolean);
    }
    if ((!topicsArray || topicsArray.length === 0) && assignedQuiz) {
      topicsArray = assignedQuiz.split(',').map(t => t.trim()).filter(Boolean);
    }
    if (!topicsArray || topicsArray.length === 0) {
      topicsArray = ['default'];
    }

    const newUser = new User({
      username: cleanUsername,
      password,
      role: role || 'user',
      assignedTopics: topicsArray,
      teacherPermission: normalizeTeacherPermission(teacherPermission)
    });
    await newUser.save();
    res.json({ success: true, message: 'User created successfully!' });
  } catch (err) {
    console.error('POST /api/admin/users error:', err);
    if (err && err.code === 11000) {
      return res.status(409).json({ success: false, message: 'Error: Username already exists.' });
    }
    if (err && err.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: `Validation error: ${err.message}` });
    }
    res.status(500).json({ success: false, message: err.message || 'Failed to create user.' });
  }
});



app.delete('/api/admin/users/:id', async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: 'User deleted successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to delete user' });
  }
});

app.put('/api/admin/users/:id', async (req, res) => {
  const { username, password, role, assignedTopics, assignedQuiz, teacherPermission } = req.body;
  try {
    let topicsArray = assignedTopics;
    if (typeof assignedTopics === 'string') {
      topicsArray = assignedTopics.split(',').map(t => t.trim()).filter(Boolean);
    }
    if ((!topicsArray || topicsArray.length === 0) && assignedQuiz) {
      topicsArray = assignedQuiz.split(',').map(t => t.trim()).filter(Boolean);
    }

    const updateData = {
      username,
      role,
      assignedTopics: topicsArray,
      teacherPermission: normalizeTeacherPermission(teacherPermission)
    };
    if (password && password.trim() !== '') {
      updateData.password = password;
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    );
    if (!updatedUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // If the edited user currently has an active session, keep it in sync
    if (req.session && req.session.user && String(req.session.user.id) === String(updatedUser._id)) {
      req.session.user.role = updatedUser.role;
      req.session.user.assignedTopics = updatedUser.assignedTopics;
      req.session.user.teacherPermission = normalizeTeacherPermission(updatedUser.teacherPermission);
    }

    res.json({ success: true, message: 'User updated successfully!', user: updatedUser });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to update user' });
  }
});

// Questions & Topics API
app.get('/api/questions', async (req, res) => {
  try {
    const category = req.query.category || 'default';
    const fetchedQuestions = await Question.find({ category: category });

    if (fetchedQuestions.length === 0 && category !== 'default') {
      const defaultQuestions = await Question.find({ category: 'default' });
      return res.json({ success: true, category: 'default', questions: defaultQuestions });
    }

    res.json({ success: true, category, questions: fetchedQuestions });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch questions' });
  }
});

app.get('/api/topics/:topicId/questions', async (req, res) => {
  try {
    const { topicId } = req.params;
    const chapterId = String(req.query.chapterId || '').trim();

    const filter = { category: topicId };
    if (chapterId && chapterId !== 'all') {
      filter.chapterId = chapterId;
    }

    const questionsList = await Question.find(filter).sort({ id: 1 });
    res.json({ success: true, questions: questionsList });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


app.post('/api/topics/:topicId/questions', async (req, res) => {
  try {
    const { topicId } = req.params;
    const { question, options, answer, category, chapterId } = req.body;
    const targetCategory = topicId || category || 'default';

    if (!chapterId) {
      return res.status(400).json({
        success: false,
        message: 'A chapter is required before adding an MCQ. Please add and select a chapter first.'
      });
    }

    const chapterExists = await Chapter.findOne({ chapterId, topic: targetCategory });
    if (!chapterExists) {
      return res.status(400).json({
        success: false,
        message: 'Selected chapter does not belong to this topic.'
      });
    }

    const lastQuestion = await Question.findOne().sort({ id: -1 });
    const newId = lastQuestion ? lastQuestion.id + 1 : 1;

    const newQuestion = new Question({
      id: newId,
      question,
      options,
      answer: parseInt(answer, 10),
      category: targetCategory,
      chapterId
    });

    await newQuestion.save();
    res.json({ success: true, message: 'Question added successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/questions/:id', async (req, res) => {
  try {
    await Question.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: 'Question deleted successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to delete question' });
  }
});

app.delete('/api/topics/:topicId/questions', requireTeacherPermission('delete'), async (req, res) => {
  try {
    const topicId = String(req.params.topicId || '').trim();
    const chapterId = String((req.body && req.body.chapterId) || req.query.chapterId || '').trim();

    if (!topicId) {
      return res.status(400).json({ success: false, message: 'Topic is required.' });
    }

    const filter = { category: topicId };
    if (chapterId && chapterId !== 'all') {
      filter.chapterId = chapterId;
    }

    const result = await Question.deleteMany(filter);
    return res.json({
      success: true,
      deletedCount: result.deletedCount || 0,
      message: `Deleted ${result.deletedCount || 0} question(s).`
    });
  } catch (err) {
    console.error('Bulk delete questions error:', err);
    return res.status(500).json({ success: false, message: 'Failed to delete questions.' });
  }
});


app.put('/api/questions/:id', async (req, res) => {
  try {
    const { question, options, answer, category, chapterId } = req.body;
    const updatePayload = {
      question,
      options,
      answer: parseInt(answer, 10),
      category
    };
    if (chapterId) {
      updatePayload.chapterId = chapterId;
    }
    await Question.findByIdAndUpdate(req.params.id, updatePayload);
    res.json({ success: true, message: 'Question updated successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to update question' });
  }
});

// Replaced Bulk Upload Endpoint: Strictly binds uploaded MCQs to selected Topic + Chapter
app.post('/api/topics/:topicId/bulk-upload', upload.single('file'), async (req, res) => {
  try {
    const topicId = String(req.params.topicId || '').trim();
    const chapterId = String(req.body.chapterId || '').trim();

    if (!topicId || !chapterId) {
      return res.status(400).json({
        success: false,
        message: 'Both Topic and Chapter must be selected before uploading MCQs.'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please choose an Excel file (.xlsx, .xls, or .csv) to upload.'
      });
    }

    const chapterDoc = await Chapter.findOne({ chapterId, topic: topicId });
    if (!chapterDoc) {
      return res.status(400).json({
        success: false,
        message: 'Selected chapter does not exist under the selected topic.'
      });
    }

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[firstSheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'The uploaded Excel sheet is empty.'
      });
    }

    const lastQuestion = await Question.findOne().sort({ id: -1 });
    let nextId = lastQuestion ? lastQuestion.id + 1 : 1;

    const questionsData = [];
    for (const row of rows) {
      const baseQuestionText = String(row.question || row.Question || '').trim();
      const explanationText = String(row.explanation || row.Explanation || '').trim();
      const questionText = explanationText
        ? `${baseQuestionText}||EXP||${explanationText}`
        : baseQuestionText;

      const options = [
        String(row.option1 || row.Option1 || '').trim(),
        String(row.option2 || row.Option2 || '').trim(),
        String(row.option3 || row.Option3 || '').trim(),
        String(row.option4 || row.Option4 || '').trim()
      ];
      const rawAnswer = row.answer !== undefined && row.answer !== '' ? row.answer : row.Answer;
      const parsedAnswer = parseInt(rawAnswer, 10);

      const hasAllOptions = options.every(opt => opt.length > 0);
      const validAnswer = Number.isInteger(parsedAnswer) && parsedAnswer >= 0 && parsedAnswer <= 3;

      if (baseQuestionText && hasAllOptions && validAnswer) {
        questionsData.push({
          id: nextId++,
          question: questionText,
          options,
          answer: parsedAnswer,
          category: topicId,
          chapterId: chapterDoc.chapterId
        });
      }
    }

    if (questionsData.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid MCQs found. Check columns: question, option1, option2, option3, option4, answer (0-3).'
      });
    }

    await Question.insertMany(questionsData);

    return res.json({
      success: true,
      count: questionsData.length,
      topic: topicId,
      chapterId: chapterDoc.chapterId,
      message: `Successfully uploaded ${questionsData.length} MCQs to "${topicId}" -> "${chapterDoc.title}".`
    });
  } catch (err) {
    console.error('Bulk upload error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to process bulk upload: ' + err.message
    });
  }
});

// Participant Chapter Progress & Weak-Point Report (JSON, CSV, or Printable HTML/PDF)
app.get('/api/reports/participant-chapter-progress', async (req, res) => {
  try {
    const rawParticipants = String(req.query.participants || 'all').trim();
    const rawChapterId = String(req.query.chapterId || 'all').trim();
    const format = String(req.query.format || 'json').trim().toLowerCase();

    const selectedParticipantSet =
      !rawParticipants || rawParticipants.toLowerCase() === 'all'
        ? null
        : new Set(
            rawParticipants
              .split(',')
              .map(s => s.trim().toLowerCase())
              .filter(Boolean)
          );

    const filterChapterId =
      !rawChapterId || rawChapterId.toLowerCase() === 'all'
        ? ''
        : rawChapterId;

    const [participants, progressDocs, chapters] = await Promise.all([
      Participant.find({}).lean(),
      ParticipantProgress.find({}).lean(),
      Chapter.find({}).lean()
    ]);

    const chapterTitleMap = new Map(
      chapters.map(c => [String(c.chapterId || '').trim(), c.title || c.chapterId])
    );

    const progressByKey = new Map();
    for (const doc of progressDocs) {
      const nKey = normalizeParticipantName(doc.name || doc.nameKey || '').toLowerCase();
      const pPin = String(doc.pin || '').trim();
      progressByKey.set(`${nKey}::${pPin}`, doc);
    }

    const combinedKeys = new Set();
    const metaByKey = new Map();

    for (const p of participants) {
      const pName = normalizeParticipantName(p.name);
      const pPin = String(p.pin || '').trim();
      const key = `${pName.toLowerCase()}::${pPin}`;
      if (!pName || !/^\d{4}$/.test(pPin)) continue;
      combinedKeys.add(key);
      metaByKey.set(key, {
        name: pName,
        pin: pPin,
        email: String(p.email || '').trim()
      });
    }

    for (const [key, doc] of progressByKey.entries()) {
      const pName = normalizeParticipantName(doc.name || doc.nameKey || '');
      const pPin = String(doc.pin || '').trim();
      if (!pName || !/^\d{4}$/.test(pPin)) continue;
      combinedKeys.add(key);
      if (!metaByKey.has(key)) {
        metaByKey.set(key, { name: pName, pin: pPin, email: '' });
      }
    }

    const reportCards = [];

    for (const key of combinedKeys) {
      if (selectedParticipantSet && !selectedParticipantSet.has(key)) {
        continue;
      }

      const meta = metaByKey.get(key);
      const progDoc = progressByKey.get(key);
      const rawAttempts = Array.isArray(progDoc && progDoc.attempts) ? progDoc.attempts : [];

      const filteredAttempts = filterChapterId
        ? rawAttempts.filter(att => String(att.chapterId || '').trim() === filterChapterId)
        : rawAttempts;

      const chapAggMap = new Map();
      for (const att of filteredAttempts) {
        const cId = String(att.chapterId || 'general').trim() || 'general';
        const cTitle = chapterTitleMap.get(cId) || (cId === 'general' ? 'General Assessment' : cId);
        const category = String(att.category || 'default').trim();

        if (!chapAggMap.has(cId)) {
          chapAggMap.set(cId, {
            chapterId: cId,
            chapterTitle: cTitle,
            category,
            attemptsCount: 0,
            totalScore: 0,
            maxPossibleScore: 0,
            totalQuestions: 0,
            correctCount: 0,
            wrongCount: 0,
            unansweredCount: 0,
            totalTime: 0,
            latestScore: att.score || 0,
            latestAttemptAt: att.completedAt || null
          });
        }

        const item = chapAggMap.get(cId);
        const qCount = att.totalQuestions || 0;
        item.attemptsCount += 1;
        item.totalScore += att.score || 0;
        item.maxPossibleScore += qCount * NEET_MARKS_CORRECT;
        item.totalQuestions += qCount;
        item.correctCount += att.correctCount || 0;
        item.wrongCount += att.wrongCount || 0;
        item.unansweredCount += att.unansweredCount || 0;
        item.totalTime += att.timeTaken || 0;

        if (!item.latestAttemptAt || new Date(att.completedAt) > new Date(item.latestAttemptAt)) {
          item.latestAttemptAt = att.completedAt;
          item.latestScore = att.score || 0;
        }
      }

      const chapterCards = Array.from(chapAggMap.values()).map(item => {
        const accuracyPct = item.totalQuestions > 0
          ? Math.round((item.correctCount / item.totalQuestions) * 100)
          : 0;
        const scorePct = item.maxPossibleScore > 0
          ? Math.max(0, Math.round((item.totalScore / item.maxPossibleScore) * 100))
          : 0;

        const isWeak = item.totalQuestions > 0 && (accuracyPct < 60 || scorePct < 50 || item.totalScore < 0);

        let weakReason = 'Strong performance';
        if (isWeak) {
          const reasons = [];
          if (accuracyPct < 60) reasons.push(`Accuracy ${accuracyPct}% (<60%)`);
          if (item.wrongCount > item.correctCount) reasons.push(`High negative marking (${item.wrongCount} wrong)`);
          if (item.unansweredCount > 0) reasons.push(`${item.unansweredCount} unanswered`);
          weakReason = reasons.join(', ') || `Score ${scorePct}%`;
        }

        return {
          ...item,
          accuracyPct,
          scorePct,
          isWeak,
          weakReason
        };
      });

      const weakChapters = chapterCards
        .filter(c => c.isWeak)
        .sort((a, b) => a.accuracyPct - b.accuracyPct || a.totalScore - b.totalScore);

      const overallQuestions = chapterCards.reduce((s, c) => s + c.totalQuestions, 0);
      const overallCorrect = chapterCards.reduce((s, c) => s + c.correctCount, 0);
      const overallWrong = chapterCards.reduce((s, c) => s + c.wrongCount, 0);
      const overallUnanswered = chapterCards.reduce((s, c) => s + c.unansweredCount, 0);
      const overallScore = chapterCards.reduce((s, c) => s + c.totalScore, 0);
      const overallMaxScore = chapterCards.reduce((s, c) => s + c.maxPossibleScore, 0);
      const overallAccuracyPct = overallQuestions > 0
        ? Math.round((overallCorrect / overallQuestions) * 100)
        : 0;

      reportCards.push({
        key,
        name: meta.name,
        pin: meta.pin,
        email: meta.email,
        attemptsCount: filteredAttempts.length,
        overallScore,
        overallMaxScore,
        overallAccuracyPct,
        overallCorrect,
        overallWrong,
        overallUnanswered,
        chapters: chapterCards,
        weakChapters
      });
    }

    reportCards.sort((a, b) => a.name.localeCompare(b.name));

    if (format === 'csv') {
      const headers = [
        'Participant Name',
        'PIN',
        'Email',
        'Chapter ID',
        'Chapter Title',
        'Category',
        'Attempts',
        'NEET Score',
        'Max Score',
        'Accuracy %',
        'Correct (+4)',
        'Wrong (-1)',
        'Unanswered (0)',
        'Status',
        'Weak Point Diagnosis'
      ];

      const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const rows = [headers.map(escapeCsv).join(',')];

      for (const card of reportCards) {
        if (!card.chapters.length) {
          rows.push([
            card.name,
            card.pin,
            card.email,
            filterChapterId || 'ALL',
            filterChapterId ? (chapterTitleMap.get(filterChapterId) || filterChapterId) : 'All Chapters',
            '',
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            'No Attempts',
            'No quiz attempts recorded in selected scope'
          ].map(escapeCsv).join(','));
          continue;
        }

        for (const ch of card.chapters) {
          rows.push([
            card.name,
            card.pin,
            card.email,
            ch.chapterId,
            ch.chapterTitle,
            ch.category,
            ch.attemptsCount,
            ch.totalScore,
            ch.maxPossibleScore,
            ch.accuracyPct,
            ch.correctCount,
            ch.wrongCount,
            ch.unansweredCount,
            ch.isWeak ? 'WEAK POINT' : 'STRONG',
            ch.weakReason
          ].map(escapeCsv).join(','));
        }
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="participant-chapter-progress-report.csv"');
      return res.send(rows.join('\n'));
    }

    if (format === 'pdf') {
      const escapeHtmlLocal = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

      const cardsHtml = reportCards.map(card => {
        const weakSummaryText = card.weakChapters.length > 0
          ? card.weakChapters.map(w => `${escapeHtmlLocal(w.chapterTitle)} (${w.accuracyPct}% acc)`).join(', ')
          : 'None identified';

        const chapRowsHtml = card.chapters.length > 0
          ? card.chapters.map(ch => `
              <tr>
                <td>${escapeHtmlLocal(ch.chapterTitle)}</td>
                <td>${escapeHtmlLocal(ch.category)}</td>
                <td>${ch.attemptsCount}</td>
                <td><strong>${ch.totalScore}</strong> / ${ch.maxPossibleScore}</td>
                <td>${ch.accuracyPct}%</td>
                <td>+${ch.correctCount * 4} (${ch.correctCount})</td>
                <td>-${ch.wrongCount * 1} (${ch.wrongCount})</td>
                <td>${ch.unansweredCount}</td>
                <td style="color:${ch.isWeak ? '#b91c1c' : '#15803d'};font-weight:700;">
                  ${ch.isWeak ? 'WEAK' : 'STRONG'} — ${escapeHtmlLocal(ch.weakReason)}
                </td>
              </tr>
            `).join('')
          : `<tr><td colspan="9" style="text-align:center;color:#64748b;">No attempts found for the selected chapter filter.</td></tr>`;

        return `
          <div style="border:1px solid #cbd5e1;border-radius:8px;padding:16px;margin-bottom:20px;page-break-inside:avoid;">
            <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e2e8f0;padding-bottom:8px;margin-bottom:10px;">
              <div>
                <h2 style="margin:0;font-size:17px;color:#0f172a;">${escapeHtmlLocal(card.name)} <span style="color:#475569;font-size:13px;">(#${escapeHtmlLocal(card.pin)})</span></h2>
                <div style="font-size:12px;color:#64748b;">${escapeHtmlLocal(card.email || 'No email recorded')}</div>
              </div>
              <div style="text-align:right;font-size:12px;">
                <div><strong>Overall NEET Score:</strong> ${card.overallScore} / ${card.overallMaxScore}</div>
                <div><strong>Overall Accuracy:</strong> ${card.overallAccuracyPct}% (${card.attemptsCount} attempt(s))</div>
              </div>
            </div>
            <div style="font-size:12px;margin-bottom:10px;background:#fef2f2;padding:8px 10px;border-radius:6px;color:#991b1b;">
              <strong>Weak Point Focus:</strong> ${weakSummaryText}
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:11.5px;">
              <thead>
                <tr style="background:#f1f5f9;text-align:left;">
                  <th style="padding:6px;border:1px solid #cbd5e1;">Chapter</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">Topic</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">Attempts</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">Score</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">Accuracy</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">+4 Marks</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">-1 Marks</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">Unanswered</th>
                  <th style="padding:6px;border:1px solid #cbd5e1;">Weak Point Analysis</th>
                </tr>
              </thead>
              <tbody>${chapRowsHtml}</tbody>
            </table>
          </div>
        `;
      }).join('');

      return res.send(`
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <meta charset="UTF-8" />
          <title>Participant Chapter Progress & Weak Point Report</title>
          <style>
            body { font-family: Arial, sans-serif; margin: 24px; color: #0f172a; }
            td, th { padding: 6px 8px; border: 1px solid #cbd5e1; }
            @media print { .no-print { display: none; } body { margin: 10px; } }
          </style>
        </head>
        <body>
          <div class="no-print" style="margin-bottom:16px;display:flex;gap:10px;align-items:center;">
            <button onclick="window.print()" style="padding:8px 16px;background:#0f172a;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;">
              Save as PDF / Print
            </button>
            <span style="font-size:12px;color:#475569;">Tip: Choose "Save as PDF" in the print dialog.</span>
          </div>
          <h1 style="margin:0 0 4px 0;font-size:22px;">NEET Participant Chapter Progress & Weak-Point Report</h1>
          <p style="margin:0 0 18px 0;font-size:12px;color:#475569;">
            Generated on ${new Date().toLocaleString('en-IN')} | Participants: ${escapeHtmlLocal(rawParticipants || 'All')} | Chapter: ${escapeHtmlLocal(rawChapterId || 'All')}
          </p>
          ${cardsHtml || '<p>No participant records match your selection.</p>'}
        </body>
        </html>
      `);
    }

    return res.json({
      success: true,
      filters: {
        participants: rawParticipants || 'all',
        chapterId: filterChapterId || 'all'
      },
      totalParticipants: reportCards.length,
      reports: reportCards
    });
  } catch (err) {
    console.error('Error generating participant chapter progress report:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to generate participant chapter progress report.'
    });
  }
});

const PDFDocument = require('pdfkit');

// Topic & Multi-Chapter PDF Builder Endpoint
// Helper: Make plain-text physics notation cleaner for PDFKit output
function formatPdfText(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/Δ/g, 'Delta ')
    .replace(/Ω/g, 'Ohm')
    .replace(/μ/g, 'mu')
    .replace(/τ/g, 'tau')
    .replace(/α/g, 'alpha')
    .replace(/∞/g, 'infinity')
    .replace(/→/g, '->')
    .replace(/±/g, '+/-')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\\Rightarrow/g, '=>')
    .replace(/\\sim/g, '~')
    .replace(/\\times/g, 'x')
    .replace(/\\cdot/g, '.')
    .replace(/\\_/g, '_')
    .replace(/\{([^{}]+)\}/g, '$1')
    .replace(/\s*\n{3,}/g, '\n\n')
    .trim();
}

// Helper: Draw a subtle horizontal rule
function drawDivider(doc, color = '#cbd5e1') {
  const y = doc.y + 4;
  doc
    .save()
    .moveTo(doc.page.margins.left, y)
    .lineTo(doc.page.width - doc.page.margins.right, y)
    .strokeColor(color)
    .lineWidth(0.75)
    .stroke()
    .restore();
  doc.moveDown(0.7);
}

// Helper: Ensure enough vertical space remains before starting a block
function ensureSpace(doc, neededHeight = 70) {
  const bottomLimit = doc.page.height - doc.page.margins.bottom;
  if (doc.y + neededHeight > bottomLimit) {
    doc.addPage();
  }
}

app.post('/api/reports/topic-chapters-pdf', async (req, res) => {
  try {
    const topic = String(req.body.topic || '').trim();
    const chapterIds = Array.isArray(req.body.chapterIds)
      ? req.body.chapterIds.map(id => String(id).trim()).filter(Boolean)
      : [];
    const includeContent = req.body.includeContent !== false;
    const includeMcqs = req.body.includeMcqs !== false;
    const includeAnswers = req.body.includeAnswers !== false;

    if (!topic || chapterIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Topic and at least one chapter are required.'
      });
    }

    const chapters = await Chapter.find({
      topic,
      $or: [
        { chapterId: { $in: chapterIds } },
        { _id: { $in: chapterIds.filter(id => mongoose.Types.ObjectId.isValid(id)) } }
      ]
    }).lean();

    if (!chapters.length) {
      return res.status(404).json({
        success: false,
        message: 'No matching chapters found for this topic.'
      });
    }

    // Preserve requested selection order where possible
    const orderMap = new Map(chapterIds.map((id, idx) => [id, idx]));
    chapters.sort((a, b) => {
      const ka = orderMap.get(String(a.chapterId || a._id)) ?? 999;
      const kb = orderMap.get(String(b.chapterId || b._id)) ?? 999;
      return ka - kb;
    });

    const resolvedChapterIds = chapters.map(c => c.chapterId).filter(Boolean);
    const mcqs = includeMcqs
      ? await Question.find({
          category: topic,
          chapterId: { $in: resolvedChapterIds }
        }).sort({ id: 1 }).lean()
      : [];

    const doc = new PDFDocument({
      margin: 48,
      size: 'A4',
      bufferPages: true
    });

    const safeFilename = `${topic.replace(/[^a-z0-9_-]/gi, '_')}_Report.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    doc.pipe(res);

    const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const generatedAt = new Date().toLocaleString('en-IN');

    // Title Banner
    doc
      .font('Helvetica-Bold')
      .fontSize(20)
      .fillColor('#0f172a')
      .text(formatPdfText(topic), { width: contentWidth, align: 'left' });

    doc
      .moveDown(0.25)
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#64748b')
      .text(`Generated: ${generatedAt}   |   Chapters: ${chapters.length}`, { align: 'left' });

    drawDivider(doc, '#94a3b8');

    const answerKey = [];

    chapters.forEach((ch, idx) => {
      if (idx > 0) doc.addPage();

      const chapterTitle = formatPdfText(ch.title || ch.chapterId);

      // Chapter Heading
      doc
        .font('Helvetica-Bold')
        .fontSize(14)
        .fillColor('#312e81')
        .text(`${idx + 1}. ${chapterTitle}`, { width: contentWidth, align: 'left' });

      drawDivider(doc, '#cbd5e1');

      // Chapter Study Content (Justified paragraphs + clean bullet lines)
      if (includeContent) {
        const cleanContent = formatPdfText(ch.content);
        if (!cleanContent) {
          doc.font('Helvetica-Oblique').fontSize(10).fillColor('#64748b').text('No reading content available.');
          doc.moveDown(0.6);
        } else {
          const blocks = cleanContent.split(/\n\s*\n/);
          for (const block of blocks) {
            const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
            for (const line of lines) {
              const isSubheading = /^\d+\.\s+[A-Z]/.test(line) && line.length < 95 && !line.includes('=');
              const isBullet = /^[-•*]\s+/.test(line);

              if (isSubheading) {
                ensureSpace(doc, 40);
                doc.moveDown(0.4);
                doc
                  .font('Helvetica-Bold')
                  .fontSize(11.5)
                  .fillColor('#0f172a')
                  .text(line, { width: contentWidth, align: 'left' });
                doc.moveDown(0.2);
              } else if (isBullet) {
                const bulletBody = line.replace(/^[-•*]\s+/, '');
                ensureSpace(doc, 32);
                doc
                  .font('Helvetica')
                  .fontSize(10)
                  .fillColor('#1e293b')
                  .text(`•  ${bulletBody}`, {
                    width: contentWidth - 12,
                    indent: 0,
                    align: 'justify',
                    lineGap: 2.5
                  });
                doc.moveDown(0.25);
              } else {
                ensureSpace(doc, 32);
                doc
                  .font('Helvetica')
                  .fontSize(10)
                  .fillColor('#1e293b')
                  .text(line, {
                    width: contentWidth,
                    align: 'justify',
                    lineGap: 2.5
                  });
                doc.moveDown(0.35);
              }
            }
          }
        }
      }

      // Chapter MCQs
      if (includeMcqs) {
        const chapterQuestions = mcqs.filter(q => q.chapterId === ch.chapterId);
        ensureSpace(doc, 48);
        doc.moveDown(0.5);
        doc
          .font('Helvetica-Bold')
          .fontSize(12.5)
          .fillColor('#0f172a')
          .text(`MCQs (${chapterQuestions.length})`, { align: 'left' });
        drawDivider(doc, '#e2e8f0');

        if (!chapterQuestions.length) {
          doc.font('Helvetica-Oblique').fontSize(10).fillColor('#64748b').text('No MCQs found for this chapter.');
          doc.moveDown(0.5);
        } else {
          chapterQuestions.forEach((q, qIdx) => {
            const rawQ = String(q.question || q.questionText || '');
            const [qPart, expPart] = rawQ.split('||EXP||');
            const qText = formatPdfText(qPart);
            const expText = expPart ? formatPdfText(expPart) : '';
            const correctIdx = q.answer !== undefined ? q.answer : q.correctAnswer;

            ensureSpace(doc, 95);

            doc
              .font('Helvetica-Bold')
              .fontSize(10)
              .fillColor('#0f172a')
              .text(`Q${qIdx + 1}. ${qText}`, {
                width: contentWidth,
                align: 'left',
                lineGap: 2
              });

            doc.moveDown(0.15);

            (q.options || []).forEach((opt, oIdx) => {
              const letter = String.fromCharCode(65 + oIdx);
              doc
                .font('Helvetica')
                .fontSize(9.5)
                .fillColor('#334155')
                .text(`${letter}. ${formatPdfText(opt)}`, {
                  width: contentWidth - 18,
                  indent: 18,
                  align: 'left',
                  lineGap: 1.5
                });
            });

            if (includeAnswers) {
              const ansLabel = Number.isInteger(correctIdx) && correctIdx >= 0
                ? String.fromCharCode(65 + correctIdx)
                : 'N/A';
              answerKey.push({
                chapter: chapterTitle,
                qNum: qIdx + 1,
                ansLabel,
                explanation: expText
              });
            }

            doc.moveDown(0.65);
          });
        }
      }
    });

    // Answer Key Section
    if (includeAnswers && answerKey.length > 0) {
      doc.addPage();
      doc
        .font('Helvetica-Bold')
        .fontSize(16)
        .fillColor('#0f172a')
        .text('Answer Key & Explanations', { align: 'left' });
      drawDivider(doc, '#94a3b8');

      answerKey.forEach(item => {
        ensureSpace(doc, 36);
        const prefix = `${item.chapter} — Q${item.qNum}: Option ${item.ansLabel}`;
        const body = item.explanation ? `  |  ${item.explanation}` : '';

        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#0f172a')
          .text(prefix, { continued: Boolean(body), width: contentWidth, align: 'left' });

        if (body) {
          doc
            .font('Helvetica')
            .fontSize(9.5)
            .fillColor('#334155')
            .text(body, { width: contentWidth, align: 'justify', lineGap: 2 });
        }
        doc.moveDown(0.45);
      });
    }

    // Running Header & Footer on Every Page
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(i);
      const pageNum = i + 1;

      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#94a3b8')
        .text(
          `${formatPdfText(topic)}  •  Page ${pageNum} of ${range.count}`,
          doc.page.margins.left,
          doc.page.height - 32,
          { width: contentWidth, align: 'center' }
        );
    }

    doc.end();
  } catch (err) {
    console.error('Error generating topic chapters PDF:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        message: err.message || 'PDF generation failed'
      });
    }
  }
});




// --- SOCKET.IO REAL-TIME GAME LOGIC ---
async function runRapidFireQuestion(roomId) {
  const room = rooms[roomId];
  if (!room || room.status !== 'active') return;

  clearRoomTimers(room);
  room.answeredParticipants = new Set();

  if (!room.questions || room.currentQuestionIndex >= room.questions.length) {
    room.status = 'ended';
    const allPlayers = Object.values(room.players || {});
    await Promise.all(allPlayers.map(player => saveParticipantAttempt(room, player)));

    const finalLeaderboard = getSortedLeaderboard(room);
    io.to(roomId).emit('teacher_leaderboard_update', finalLeaderboard);
    io.to(roomId).emit('participant_final_results', finalLeaderboard);
    io.to(roomId).emit('quiz_ended');
    return;
  }

  const q = room.questions[room.currentQuestionIndex];
  room.currentQuestionIndex++;
  room.currentQuestionStartTime = Date.now();

  io.to(roomId).emit('next_rapid_question', {
    questionIndex: room.currentQuestionIndex,
    total: room.questions.length,
    question: q.question || q.questionText,
    options: q.options
  });

  let timeLeft = 20;
  io.to(roomId).emit('timer_tick', timeLeft);

  room.questionTimer = setInterval(() => {
    const activeRoom = rooms[roomId];
    if (!activeRoom || activeRoom.status !== 'active') {
      if (activeRoom && activeRoom.questionTimer) {
        clearInterval(activeRoom.questionTimer);
        activeRoom.questionTimer = null;
      }
      return;
    }

    timeLeft--;
    io.to(roomId).emit('timer_tick', timeLeft);

    if (timeLeft <= 0) {
      clearRoomTimers(activeRoom);
      io.to(roomId).emit('teacher_leaderboard_update', getSortedLeaderboard(activeRoom, { activeOnly: true }));
      activeRoom.nextQuestionTimeout = setTimeout(() => {
        runRapidFireQuestion(roomId);
      }, 3000);
    }
  }, 1000);
}

function beginActualQuiz(roomId) {
  const room = rooms[roomId];
  if (!room || room.status === 'active') return;

  clearRoomTimers(room);
  room.status = 'active';
  io.to(roomId).emit('quiz_started', { mode: room.mode, questions: room.questions });

  if (room.mode === 'rapid' || room.mode === 'chapter_rapid') {
    room.currentQuestionIndex = 0;
    runRapidFireQuestion(roomId);
  } else if (room.mode === 'paper' || room.mode === 'chapter_paper') {
    const formattedQuestions = (room.questions || []).map(q => ({
      question: q.question || q.questionText,
      options: q.options,
      answer: q.answer !== undefined ? q.answer : q.correctAnswer
    }));

    io.to(roomId).emit('display_paper_quiz', {
      questions: formattedQuestions,
      totalQuestions: (room.questions || []).length
    });
  }
}

io.on('connection', (socket) => {
  socket.on('join_room', ({ roomId, name, pin }) => {
    const room = attachPlayerToRoom(socket, roomId, name, pin);
    if (!room) return socket.emit('error_msg', 'Room not found! Please wait for host to create room.');

    const activePlayers = getActivePlayersList(room);
    socket.emit('joined_successfully', { roomId, name: room.players[socket.id].name, mode: room.mode });
    io.to(roomId).emit('player_list_update', activePlayers);
    syncPlayerToCurrentRoomState(socket, room);
  });

  socket.on('create_teacher_room', async ({ roomId, category, mode, chapterId }) => {
    if (rooms[roomId]) {
      clearRoomTimers(rooms[roomId]);
      clearRoomDisconnectTimers(rooms[roomId]);
    }

    let fetchedQuestions = [];
    if (chapterId) {
      fetchedQuestions = await Question.find({ chapterId, category });
    } else if (category) {
      fetchedQuestions = await Question.find({ category });
    }

    if (!fetchedQuestions || fetchedQuestions.length === 0) {
      socket.emit('room_blocked', {
        message: 'MCQ assessment is not available. Please create MCQ assessment before launching the QR.'
      });
      return;
    }

    socket.join(roomId);

    let chapterText = 'Please read the assigned material carefully before the assessment begins.';
    if (chapterId) {
      const foundChapter = await Chapter.findOne({ chapterId });
      if (foundChapter) {
        chapterText = foundChapter.content;
      }
    }

    const reqHost = socket.handshake.headers.host;
    const protocol = socket.handshake.headers['x-forwarded-proto'] || 'http';
    const rawBaseUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || (reqHost && !reqHost.includes('localhost') && !reqHost.includes('127.0.0.1') ? `${protocol}://${reqHost}` : `http://${getLocalIpAddress()}:${PORT}`);

    const cleanBaseUrl = rawBaseUrl.replace(/\/+$/, '');
    const joinUrl = `${cleanBaseUrl}/participant.html?room=${roomId}&category=${encodeURIComponent(category)}&mode=${mode}&total=${fetchedQuestions.length}`;

    console.log('Cleaned Participant QR URL:', joinUrl);
    const qrImage = await QRCode.toDataURL(joinUrl);

    rooms[roomId] = {
      roomId,
      category,
      mode,
      chapterId,
      questions: fetchedQuestions,
      chapterText,
      currentQuestionIndex: 0,
      players: {},
      disconnectTimers: {},
      answers: {},
      answeredParticipants: new Set(),
      questionTimer: null,
      nextQuestionTimeout: null,
      readingTimeout: null,
      status: 'waiting'
    };

    socket.emit('room_ready', { qrCode: qrImage, roomId });
  });

  socket.on('join_teacher_lobby', ({ roomId, name, pin }) => {
    const room = attachPlayerToRoom(socket, roomId, name, pin);
    if (!room) return socket.emit('error_msg', 'Room not found! Please create the room first.');

    const activePlayers = getActivePlayersList(room);
    socket.emit('joined_successfully', { roomId, name: room.players[socket.id].name, mode: room.mode });

    io.to(roomId).emit('lobby_update', {
      players: activePlayers,
      mode: room.mode,
      category: room.category,
      totalQuestions: room.questions ? room.questions.length : 0
    });

    syncPlayerToCurrentRoomState(socket, room);
  });

  socket.on('start_teacher_quiz', async (roomId) => {
    const room = rooms[roomId];
    if (!room) return;

    clearRoomTimers(room);

    if (!room.questions || room.questions.length === 0) {
      if (room.chapterId) {
        room.questions = await Question.find({ chapterId: room.chapterId, category: room.category });
      } else if (room.category) {
        room.questions = await Question.find({ category: room.category });
      }
      if (!room.questions || room.questions.length === 0) {
        return;
      }
    }

    if (room.mode === 'chapter_rapid' || room.mode === 'chapter_paper') {
      room.status = 'reading';
      io.to(roomId).emit('start_reading_phase', {
        chapterText: room.chapterText,
        readingTime: 300
      });

      room.readingTimeout = setTimeout(() => {
        beginActualQuiz(roomId);
      }, 300000);
    } else {
      beginActualQuiz(roomId);
    }
  });

  socket.on('chapter_voiceover_finished', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room || room.status !== 'reading') return;

    if (room.readingTimeout) {
      clearTimeout(room.readingTimeout);
      room.readingTimeout = null;
    }
    beginActualQuiz(roomId);
  });

  // NEET-Style Scoring (+4 Correct, -1 Incorrect) for Rapid-Fire Mode
  socket.on('submit_rapid_answer', ({ roomId, optionIndex }) => {
    const room = rooms[roomId];
    if (!room || room.status !== 'active' || !room.players || !room.players[socket.id]) return;
    if (!room.answeredParticipants) room.answeredParticipants = new Set();

    if (room.answeredParticipants.has(socket.id)) return;
    room.answeredParticipants.add(socket.id);

    const currentQ = room.questions && room.questions[room.currentQuestionIndex - 1];
    if (!currentQ) return;

    const correctAnswer = currentQ.answer !== undefined ? currentQ.answer : currentQ.correctAnswer;
    const isCorrect = optionIndex === correctAnswer;

    const elapsedSeconds = Math.max(
      0,
      Math.floor((Date.now() - (room.currentQuestionStartTime || Date.now())) / 1000)
    );
    room.players[socket.id].totalTime = (room.players[socket.id].totalTime || 0) + elapsedSeconds;

    let earnedPoints = NEET_MARKS_UNANSWERED;
    if (isCorrect) {
      earnedPoints = NEET_MARKS_CORRECT; // +4
      room.players[socket.id].score += NEET_MARKS_CORRECT;
      room.players[socket.id].correctCount = (room.players[socket.id].correctCount || 0) + 1;
    } else {
      earnedPoints = NEET_MARKS_WRONG; // -1
      room.players[socket.id].score += NEET_MARKS_WRONG;
      room.players[socket.id].wrongCount = (room.players[socket.id].wrongCount || 0) + 1;
    }

    socket.emit('answer_feedback', {
      correct: isCorrect,
      correctAnswer,
      score: room.players[socket.id].score,
      earned: earnedPoints
    });

    io.to(roomId).emit('teacher_leaderboard_update', getSortedLeaderboard(room, { activeOnly: true }));

    const activePlayersCount = getActivePlayersList(room).length;
    if (activePlayersCount > 0 && room.answeredParticipants.size >= activePlayersCount) {
      clearRoomTimers(room);
      room.nextQuestionTimeout = setTimeout(() => {
        runRapidFireQuestion(roomId);
      }, 5000);
    }
  });

  // NEET-Style Scoring (+4 Correct, -1 Incorrect, 0 Unanswered) for Paper Mode
  socket.on('submit_paper_answers', async ({ roomId, answers, timeTaken }) => {
    const room = rooms[roomId];
    if (!room || !room.players || !room.players[socket.id]) return;

    let score = 0;
    let correctCount = 0;
    let wrongCount = 0;

    (room.questions || []).forEach((q, index) => {
      const correctAnswer = q.answer !== undefined ? q.answer : q.correctAnswer;
      const selected = answers ? answers[index] : null;
      if (selected !== null && selected !== undefined) {
        if (selected === correctAnswer) {
          score += NEET_MARKS_CORRECT; // +4
          correctCount++;
        } else {
          score += NEET_MARKS_WRONG; // -1
          wrongCount++;
        }
      }
    });

    const player = room.players[socket.id];
    player.score = score;
    player.totalTime = timeTaken || 0;
    player.correctCount = correctCount;
    player.wrongCount = wrongCount;
    await saveParticipantAttempt(room, player);

    const activePlayers = getActivePlayersList(room);
    io.to(roomId).emit('lobby_update', { players: activePlayers });
    io.to(roomId).emit('teacher_leaderboard_update', getSortedLeaderboard(room, { activeOnly: true }));
    socket.emit('paper_submitted_success', {
      score,
      total: (room.questions || []).length,
      correctCount,
      wrongCount,
      timeTaken: player.totalTime
    });
  });

  socket.on('disconnect', (reason) => {
    console.log(`Socket ${socket.id} disconnected. Reason: ${reason}`);

    for (const roomId of Object.keys(rooms)) {
      const room = rooms[roomId];
      if (!room || !room.players || !room.players[socket.id]) continue;

      room.players[socket.id].disconnected = true;
      if (!room.disconnectTimers) room.disconnectTimers = {};

      if (room.disconnectTimers[socket.id]) {
        clearTimeout(room.disconnectTimers[socket.id]);
      }

      room.disconnectTimers[socket.id] = setTimeout(() => {
        const currentRoom = rooms[roomId];
        if (!currentRoom || !currentRoom.players || !currentRoom.players[socket.id]) return;

        delete currentRoom.players[socket.id];
        delete currentRoom.disconnectTimers[socket.id];
        if (currentRoom.answeredParticipants) {
          currentRoom.answeredParticipants.delete(socket.id);
        }

        const activePlayers = getActivePlayersList(currentRoom);
        io.to(roomId).emit('player_list_update', activePlayers);
        io.to(roomId).emit('lobby_update', {
          players: activePlayers,
          mode: currentRoom.mode,
          category: currentRoom.category,
          totalQuestions: currentRoom.questions ? currentRoom.questions.length : 0
        });

        if (currentRoom.status === 'active' && (currentRoom.mode === 'rapid' || currentRoom.mode === 'chapter_rapid')) {
          const totalActive = activePlayers.length;
          if (totalActive > 0 && currentRoom.answeredParticipants && currentRoom.answeredParticipants.size >= totalActive) {
            clearRoomTimers(currentRoom);
            currentRoom.nextQuestionTimeout = setTimeout(() => {
              runRapidFireQuestion(roomId);
            }, 2000);
          }
        }
      }, DISCONNECT_GRACE_MS);
    }
  });
});

// Admin Seeder
async function seedAdminUser() {
  try {
    const adminUsername = process.env.ADMIN_USERNAME;
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminUsername || !adminPassword) {
      console.warn('⚠️ ADMIN_USERNAME or ADMIN_PASSWORD not set. Skipping initial admin seed.');
      return;
    }

    const adminExists = await User.findOne({ role: 'admin' });
    if (!adminExists) {
      await User.create({
        username: adminUsername,
        password: adminPassword,
        role: 'admin',
        assignedTopics: ['default', 'banking', 'finance']
      });
      console.log('✅ Initial Admin created successfully from environment variables!');
    }
  } catch (err) {
    console.error('Error seeding admin user:', err);
  }
}

// --- INITIALIZE SERVER & DB CONNECTION ONCE ---
const PORT = process.env.PORT || 4000;
const HOST = '0.0.0.0';

mongoose.connect(process.env.MONGODB_URI)
  .then(() => {
    console.log('Successfully connected to MongoDB Atlas.');
    seedAdminUser();

    server.listen(PORT, HOST, () => {
      const localIP = getLocalIpAddress();
      console.log('----------------------------------------------------');
      console.log(`Server running locally at: http://localhost:${PORT}`);
      console.log(`Network Join Link: http://${localIP}:${PORT}/participant.html`);
      console.log('----------------------------------------------------');
    });
  })
  .catch((err) => console.error('MongoDB connection error:', err));
  
  