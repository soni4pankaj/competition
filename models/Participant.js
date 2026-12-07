const mongoose = require('mongoose');

const participantSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    pin: {
      type: String,
      required: true,
      match: /^\d{4}$/
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      unique: true
    }
  },
  { timestamps: true }
);

participantSchema.index({ name: 1, pin: 1 }, { unique: true });

module.exports = mongoose.model('Participant', participantSchema);
