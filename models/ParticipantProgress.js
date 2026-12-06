const mongoose = require('mongoose');

const attemptSchema = new mongoose.Schema({
  roomId: { type: String, required: true, trim: true },
  category: { type: String, default: 'default', trim: true },
  chapterId: { type: String, default: '', trim: true },
  mode: { type: String, default: 'rapid', trim: true },
  score: { type: Number, default: 0 },
  totalQuestions: { type: Number, default: 0 },
  correctCount: { type: Number, default: 0 },
  wrongCount: { type: Number, default: 0 },
  unansweredCount: { type: Number, default: 0 },
  timeTaken: { type: Number, default: 0 },
  completedAt: { type: Date, default: Date.now }
}, { _id: false });

const participantProgressSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  nameKey: { type: String, required: true, trim: true, lowercase: true },
  pin: { type: String, required: true, trim: true },
  attempts: { type: [attemptSchema], default: [] }
}, { timestamps: true });

// Unique participant profile per normalized name + 4-digit PIN
participantProgressSchema.index({ nameKey: 1, pin: 1 }, { unique: true });

module.exports = mongoose.model('ParticipantProgress', participantProgressSchema);
