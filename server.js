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
const adminRoutes = require('./routes/admin');
const chapterRoutes = require('./routes/chapters');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const upload = multer({ storage: multer.memoryStorage() });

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

let questions = [];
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

// Helper: Active (non-disconnected) players in a room
function getActivePlayersList(room) {
  if (!room || !room.players) return [];
  return Object.values(room.players).filter(p => !p.disconnected);
}

// Helper: Leaderboard sorting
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
function attachPlayerToRoom(socket, roomId, name) {
  const room = rooms[roomId];
  if (!room) return null;

  socket.join(roomId);
  socket.data.roomId = roomId;
  socket.data.playerName = name;

  if (!room.players) room.players = {};
  if (!room.disconnectTimers) room.disconnectTimers = {};

  if (room.disconnectTimers[socket.id]) {
    clearTimeout(room.disconnectTimers[socket.id]);
    delete room.disconnectTimers[socket.id];
  }

  // Reconnect/rejoin by same player name: preserve score/totalTime and replace stale socket entry
  const existingByName = Object.values(room.players).find(
    p => p.id !== socket.id && p.name === name
  );

  if (existingByName) {
    if (room.disconnectTimers[existingByName.id]) {
      clearTimeout(room.disconnectTimers[existingByName.id]);
      delete room.disconnectTimers[existingByName.id];
    }
    const preservedScore = existingByName.score || 0;
    const preservedTime = existingByName.totalTime || 0;
    delete room.players[existingByName.id];
    if (room.answeredParticipants) {
      room.answeredParticipants.delete(existingByName.id);
    }
    room.players[socket.id] = {
      id: socket.id,
      name,
      score: preservedScore,
      totalTime: preservedTime,
      disconnected: false
    };
  } else if (!room.players[socket.id]) {
    room.players[socket.id] = {
      id: socket.id,
      name,
      score: 0,
      totalTime: 0,
      disconnected: false
    };
  } else {
    room.players[socket.id].name = name;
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

// Protected Teacher Dashboard
app.get('/teacher-dashboard', requireTeacherAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'teacher.html'));
});

// Current User Session
app.get('/api/current-user', (req, res) => {
  if (req.session && req.session.user) {
    res.json({ success: true, user: req.session.user });
  } else {
    res.status(401).json({ success: false, message: 'Not authenticated' });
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
      assignedTopics: user.assignedTopics && user.assignedTopics.length > 0 ? user.assignedTopics : ['default']
    };

    res.json({ success: true, user: req.session.user });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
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
  const { username, password, role, assignedTopics, assignedQuiz } = req.body;
  try {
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

    const newUser = new User({ username, password, role: role || 'user', assignedTopics: topicsArray });
    await newUser.save();
    res.json({ success: true, message: 'User created successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error: Username may already exist.' });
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
  const { username, password, role, assignedTopics, assignedQuiz } = req.body;
  try {
    let topicsArray = assignedTopics;
    if (typeof assignedTopics === 'string') {
      topicsArray = assignedTopics.split(',').map(t => t.trim()).filter(Boolean);
    }
    if ((!topicsArray || topicsArray.length === 0) && assignedQuiz) {
      topicsArray = assignedQuiz.split(',').map(t => t.trim()).filter(Boolean);
    }

    const updateData = { username, role, assignedTopics: topicsArray };
    if (password && password.trim() !== '') {
      updateData.password = password;
    }

    const updatedUser = await User.findByIdAndUpdate(req.params.id, updateData, { new: true });
    if (!updatedUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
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
    const questionsList = await Question.find({ category: topicId });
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

// --- SOCKET.IO REAL-TIME GAME LOGIC ---
function runRapidFireQuestion(roomId) {
  const room = rooms[roomId];
  if (!room || room.status !== 'active') return;

  clearRoomTimers(room);
  room.answeredParticipants = new Set();

  if (!room.questions || room.currentQuestionIndex >= room.questions.length) {
    const finalLeaderboard = getSortedLeaderboard(room);
    io.to(roomId).emit('teacher_leaderboard_update', finalLeaderboard);
    io.to(roomId).emit('participant_final_results', finalLeaderboard);
    io.to(roomId).emit('quiz_ended');
    room.status = 'ended';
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
  socket.on('join_room', ({ roomId, name }) => {
    const room = attachPlayerToRoom(socket, roomId, name);
    if (!room) return socket.emit('error_msg', 'Room not found! Please wait for host to create room.');

    const activePlayers = getActivePlayersList(room);
    socket.emit('joined_successfully', { roomId, name, mode: room.mode });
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

  socket.on('join_teacher_lobby', ({ roomId, name }) => {
    const room = attachPlayerToRoom(socket, roomId, name);
    if (!room) return socket.emit('error_msg', 'Room not found! Please create the room first.');

    const activePlayers = getActivePlayersList(room);
    socket.emit('joined_successfully', { roomId, name, mode: room.mode });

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

    let earnedPoints = 0;
    if (isCorrect) {
      if (elapsedSeconds <= 10) earnedPoints = 15;
      else if (elapsedSeconds <= 15) earnedPoints = 10;
      else earnedPoints = 5;
      room.players[socket.id].score += earnedPoints;
    } else {
      earnedPoints = -5;
      room.players[socket.id].score -= 5;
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

  socket.on('submit_paper_answers', ({ roomId, answers, timeTaken }) => {
    const room = rooms[roomId];
    if (!room || !room.players || !room.players[socket.id]) return;

    let score = 0;
    (room.questions || []).forEach((q, index) => {
      const correctAnswer = q.answer !== undefined ? q.answer : q.correctAnswer;
      if (answers && answers[index] === correctAnswer) {
        score += 15;
      }
    });

    room.players[socket.id].score = score;
    room.players[socket.id].totalTime = timeTaken || 0;

    const activePlayers = getActivePlayersList(room);
    io.to(roomId).emit('lobby_update', { players: activePlayers });
    io.to(roomId).emit('teacher_leaderboard_update', getSortedLeaderboard(room, { activeOnly: true }));
    socket.emit('paper_submitted_success', {
      score,
      total: (room.questions || []).length,
      timeTaken: room.players[socket.id].totalTime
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
        password: adminPassword, // new is C0mp@2026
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
  