// --- Participant Quiz, PIN Keypad, Voiceover & Summary Script ---

document.addEventListener('DOMContentLoaded', () => {
  const socket = typeof window.io === 'function' ? window.io() : io();

  // Official NEET Marking Scheme Constants
  const NEET_MARKS_CORRECT = 4;
  const NEET_MARKS_WRONG = -1;

  // Audio Elements
  const bgMusic = document.getElementById('bg-music');
  const correctSfx = document.getElementById('correct-sfx');
  const wrongSfx = document.getElementById('wrong-sfx');

  // DOM Elements
  const joinBox = document.getElementById('join-box');
  const waitingBox = document.getElementById('waiting-box');
  const questionBox = document.getElementById('question-box');
  const scoreboardBox = document.getElementById('scoreboard-box');

  const roomInput = document.getElementById('room-input');
  const nameInput = document.getElementById('name-input');
  const emailRegistrationBox = document.getElementById('email-registration-box');
  const emailInput = document.getElementById('email-input');
  const joinBtn = document.getElementById('join-btn');
  const errorMsg = document.getElementById('error-msg');
  const playerDisplayName = document.getElementById('player-display-name');

  const voiceoverBar = document.getElementById('voiceover-bar');
  const voiceoverStatus = document.getElementById('voiceover-status');
  const toggleVoiceBtn = document.getElementById('toggle-voice-btn');

  const questionText = document.getElementById('question-text');
  const timerContainer = document.getElementById('timer-container');
  const timerDisplay = document.getElementById('timer-display');
  const optionsContainer = document.getElementById('options-container');
  const answerStatus = document.getElementById('answer-status');
  const explanationBox = document.getElementById('explanation-box');
  const explanationText = document.getElementById('explanation-text');
  const scoreList = document.getElementById('score-list');

  const quizSummarySection = document.getElementById('quiz-summary-section');
  const quizSummaryList = document.getElementById('quiz-summary-list');
  const progressSection = document.getElementById('participant-progress-section');
  const progressContent = document.getElementById('participant-progress-content');

  const paperTimerContainer = document.getElementById('paper-timer-container');
  const paperTimerDisplay = document.getElementById('paper-timer-display');

  const urlParams = new URLSearchParams(window.location.search);
  const roomParam = urlParams.get('room');
  const modeParam = urlParams.get('mode');
  const totalParam = urlParams.get('total');

  function isChapterMode(mode) {
    return mode === 'chapter_rapid' || mode === 'chapter_paper';
  }

  function splitQuestionAndExplanation(rawQuestion) {
    const str = String(rawQuestion || '');
    const delimiter = '||EXP||';
    const idx = str.indexOf(delimiter);
    if (idx === -1) {
      return { question: str.trim(), explanation: '' };
    }
    return {
      question: str.slice(0, idx).trim(),
      explanation: str.slice(idx + delimiter.length).trim()
    };
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatOptionLabel(options, index) {
    if (index === null || index === undefined || index < 0 || !Array.isArray(options) || !options[index]) {
      return null;
    }
    const letter = String.fromCharCode(65 + index);
    return `${letter}. ${options[index]}`;
  }

  function resetExplanationBox() {
    if (explanationBox) explanationBox.classList.add('hidden');
    if (explanationText) explanationText.textContent = '';
  }

  function revealExplanationBox() {
    if (!currentQuestionExplanation) {
      resetExplanationBox();
      return;
    }
    if (explanationText) explanationText.textContent = currentQuestionExplanation;
    if (explanationBox) explanationBox.classList.remove('hidden');
  }

  function applyAnswerHighlight(isCorrect, correctAnswerIndex) {
    const buttons = Array.from(optionsContainer.querySelectorAll('button.option-btn'));
    buttons.forEach((btn, idx) => {
      btn.disabled = true;
      const baseLabel = btn.dataset.baseLabel || btn.textContent;
      btn.classList.remove('option-correct', 'option-wrong');

      if (typeof correctAnswerIndex === 'number' && idx === correctAnswerIndex) {
        btn.classList.add('option-correct');
        btn.textContent = `✓ ${baseLabel}`;
      } else if (btn === selectedBtnRef) {
        if (isCorrect) {
          btn.classList.add('option-correct');
          btn.textContent = `✓ ${baseLabel}`;
        } else {
          btn.classList.add('option-wrong');
          btn.textContent = `✗ ${baseLabel}`;
        }
      }
    });
  }

  // --- End-of-Quiz Attempt Tracking & Summary Renderer ---
  let attemptRecords = [];
  let activeRecordIndex = -1;

  function resetAttemptRecords() {
    attemptRecords = [];
    activeRecordIndex = -1;
    if (quizSummarySection) quizSummarySection.classList.add('hidden');
    if (quizSummaryList) quizSummaryList.innerHTML = '';
    resetProgressSection();
  }

  function recordDisplayedQuestion({ key, qNumber, question, options, explanation }) {
    const existingIdx = attemptRecords.findIndex(item => item.key === key);
    if (existingIdx !== -1) {
      activeRecordIndex = existingIdx;
      return;
    }
    attemptRecords.push({
      key,
      qNumber,
      question,
      options: Array.isArray(options) ? [...options] : [],
      explanation: explanation || '',
      selectedIndex: null,
      correctIndex: null,
      isCorrect: null
    });
    activeRecordIndex = attemptRecords.length - 1;
  }

  function recordSelectedOption(selectedIndex) {
    if (activeRecordIndex >= 0 && attemptRecords[activeRecordIndex]) {
      attemptRecords[activeRecordIndex].selectedIndex = selectedIndex;
    }
  }

  function recordAnswerOutcome(isCorrect, correctAnswerIndex) {
    if (activeRecordIndex >= 0 && attemptRecords[activeRecordIndex]) {
      const rec = attemptRecords[activeRecordIndex];
      if (typeof correctAnswerIndex === 'number') {
        rec.correctIndex = correctAnswerIndex;
      }
      rec.isCorrect = Boolean(isCorrect);
    }
  }

  function renderQuizSummary() {
    if (!quizSummarySection || !quizSummaryList) return;
    if (!attemptRecords || attemptRecords.length === 0) {
      quizSummarySection.classList.add('hidden');
      return;
    }

    quizSummaryList.innerHTML = attemptRecords.map((item, idx) => {
      const qNum = item.qNumber || (idx + 1);
      const hasSelection = typeof item.selectedIndex === 'number' && item.selectedIndex >= 0;
      const selectedText = formatOptionLabel(item.options, item.selectedIndex) || 'Not Answered';
      const correctText = formatOptionLabel(item.options, item.correctIndex);

      let cardClass = 'summary-card is-unanswered';
      let badgeClass = 'summary-badge badge-unanswered';
      let badgeLabel = 'Unanswered (0)';

      if (item.isCorrect === true) {
        cardClass = 'summary-card is-correct';
        badgeClass = 'summary-badge badge-correct';
        badgeLabel = `✓ Correct (+${NEET_MARKS_CORRECT})`;
      } else if (hasSelection || item.isCorrect === false) {
        cardClass = 'summary-card is-wrong';
        badgeClass = 'summary-badge badge-wrong';
        badgeLabel = `✗ Incorrect (${NEET_MARKS_WRONG})`;
      }

      const showCorrectRow = item.isCorrect !== true && correctText;
      const explanationBlock = item.explanation
        ? `<div class="summary-exp"><strong>💡 Explanation:</strong> ${escapeHtml(item.explanation)}</div>`
        : `<div class="summary-exp"><strong>💡 Explanation:</strong> No explanation provided for this question.</div>`;

      return `
        <div class="${cardClass}">
          <div class="summary-q-header">
            <span>Q${qNum}: ${escapeHtml(item.question)}</span>
            <span class="${badgeClass}">${badgeLabel}</span>
          </div>
          <div class="summary-line"><strong>Your Selection:</strong> ${escapeHtml(selectedText)}</div>
          ${showCorrectRow ? `<div class="summary-line" style="color: #15803d;"><strong>Correct Option:</strong> ${escapeHtml(correctText)}</div>` : ''}
          ${explanationBlock}
        </div>
      `;
    }).join('');

    quizSummarySection.classList.remove('hidden');
  }

  let currentRoomId = '';
  let currentPlayerName = '';
  let currentPlayerPin = '';
  let hasJoinedOnce = false;
  let awaitingNewEmailRegistration = false;
  let selectedBtnRef = null;
  let currentQuestionExplanation = '';
  let lastRenderedRapidQuestionKey = '';
  let roomGameMode = modeParam || 'manual';
  let isChapterVoiceOverMode = isChapterMode(roomGameMode);
  let paperInterval = null;
  let readingInterval = null;
  let paperStartTime = 0;

  // 4-Digit PIN Keypad Controls
  const pinDots = Array.from(document.querySelectorAll('#pin-boxes .pin-dot'));
  const pinKeypad = document.getElementById('pin-keypad');

  function renderPinBoxes() {
    pinDots.forEach((dot, idx) => {
      const digit = currentPlayerPin[idx] || '';
      dot.textContent = digit;
      dot.classList.toggle('filled', Boolean(digit));
    });
  }

  if (pinKeypad) {
    pinKeypad.addEventListener('click', (e) => {
      const btn = e.target.closest('button.pin-key');
      if (!btn) return;
      const digit = btn.dataset.digit;
      const action = btn.dataset.action;

      if (digit !== undefined) {
        if (currentPlayerPin.length < 4) {
          currentPlayerPin += digit;
          renderPinBoxes();
        }
      } else if (action === 'back') {
        currentPlayerPin = currentPlayerPin.slice(0, -1);
        renderPinBoxes();
      } else if (action === 'clear') {
        currentPlayerPin = '';
        renderPinBoxes();
      }
    });
  }

  // Voice-over & reading state
  let currentPlainChapterText = '';
  let chapterSentences = [];
  let currentSentenceIndex = 0;
  let voiceLang = 'en-IN';
  let voiceRate = 0.95;
  let isSpeakingChapter = false;
  let isVoicePausedByUser = false;
  let isInReadingPhase = false;
  let hasSpokenChapterOnReadingStart = false;
  let resumeSpeakTimeout = null;

  if (roomParam && roomInput) { roomInput.value = roomParam; }
  if (totalParam) {
    const totalCountEl = document.getElementById('total-questions-count');
    if (totalCountEl) { totalCountEl.textContent = totalParam; }
  }

  function pauseBgMusic() {
    if (bgMusic && !bgMusic.paused) {
      bgMusic.pause();
    }
  }

  function resumeBgMusic() {
    if (isInReadingPhase || isSpeakingChapter) return;
    if (bgMusic) {
      bgMusic.volume = 1.0;
      bgMusic.play().catch(err => console.log('BG Music resume prevented:', err));
    }
  }

  function htmlToPlainText(htmlOrText) {
    const temp = document.createElement('div');
    temp.innerHTML = htmlOrText || '';
    return (temp.textContent || temp.innerText || '').replace(/\s+/g, ' ').trim();
  }

  function buildChapterSentences(plainText) {
    if (!plainText) return [];
    const rawParts = plainText.match(/[^.!?;]+[.!?;]+(\s|$)|[^.!?;]+$/g) || [plainText];
    return rawParts.map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  function getPreferredVoice(lang = 'en-IN') {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    return voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(lang.toLowerCase())) || null;
  }

  function updateVoiceButtonLabel() {
    if (!toggleVoiceBtn) return;
    if (isSpeakingChapter) {
      toggleVoiceBtn.textContent = 'Pause Voice';
    } else if (chapterSentences.length > 0 && currentSentenceIndex > 0 && currentSentenceIndex < chapterSentences.length) {
      toggleVoiceBtn.textContent = `Resume (Part ${currentSentenceIndex + 1}/${chapterSentences.length})`;
    } else if (chapterSentences.length > 0) {
      toggleVoiceBtn.textContent = 'Play / Replay Voice';
    } else {
      toggleVoiceBtn.textContent = 'Play / Pause Voice';
    }
  }

  function clearPendingSpeakTimeout() {
    if (resumeSpeakTimeout) {
      clearTimeout(resumeSpeakTimeout);
      resumeSpeakTimeout = null;
    }
  }

  function speakSentenceAt(index) {
    if (!('speechSynthesis' in window)) return;
    if (!chapterSentences || chapterSentences.length === 0) return;

    if (index >= chapterSentences.length) {
      isSpeakingChapter = false;
      isVoicePausedByUser = false;
      currentSentenceIndex = 0;
      updateVoiceButtonLabel();
      if (voiceoverStatus) {
        voiceoverStatus.textContent = '✅ Narration complete — displaying questions...';
      }
      if (isInReadingPhase && isChapterVoiceOverMode && currentRoomId) {
        socket.emit('chapter_voiceover_finished', { roomId: currentRoomId });
      }
      finishReadingPhaseAndResumeMusic();
      return;
    }

    const safeIndex = Math.max(0, index);
    currentSentenceIndex = safeIndex;
    isSpeakingChapter = true;
    isVoicePausedByUser = false;
    pauseBgMusic();
    updateVoiceButtonLabel();

    if (voiceoverStatus) {
      voiceoverStatus.textContent = `🔊 Reading part ${safeIndex + 1} of ${chapterSentences.length} (music paused)...`;
    }

    const sentence = chapterSentences[safeIndex];
    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.lang = voiceLang;
    utterance.rate = voiceRate;

    const matchedVoice = getPreferredVoice(voiceLang);
    if (matchedVoice) utterance.voice = matchedVoice;

    utterance.onstart = () => {
      currentSentenceIndex = safeIndex;
      updateVoiceButtonLabel();
    };

    utterance.onend = () => {
      if (isVoicePausedByUser || !isSpeakingChapter) {
        return;
      }
      const nextIdx = safeIndex + 1;
      currentSentenceIndex = nextIdx;
      speakSentenceAt(nextIdx);
    };

    utterance.onerror = (event) => {
      if (event && (event.error === 'interrupted' || event.error === 'canceled')) {
        return;
      }
      isSpeakingChapter = false;
      updateVoiceButtonLabel();
      if (voiceoverStatus) {
        voiceoverStatus.textContent = `⚠️ Voice paused at part ${safeIndex + 1} — click Play`;
      }
      if (!isInReadingPhase) {
        resumeBgMusic();
      }
    };

    window.speechSynthesis.speak(utterance);
  }

  function pauseChapterVoiceOver({ resumeMusic = false } = {}) {
    clearPendingSpeakTimeout();
    isVoicePausedByUser = true;
    isSpeakingChapter = false;

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    updateVoiceButtonLabel();
    const partNum = Math.min(currentSentenceIndex + 1, Math.max(chapterSentences.length, 1));
    if (voiceoverStatus) {
      voiceoverStatus.textContent = isInReadingPhase
        ? `⏸️ Paused at part ${partNum} of ${Math.max(chapterSentences.length, 1)} (music stays paused until reading ends)`
        : '⏸️ Voice paused';
    }

    if (resumeMusic && !isInReadingPhase) {
      resumeBgMusic();
    }
  }

  function resetChapterVoiceOverState({ resumeMusic = false } = {}) {
    clearPendingSpeakTimeout();
    isVoicePausedByUser = true;
    isSpeakingChapter = false;
    chapterSentences = [];
    currentSentenceIndex = 0;

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    updateVoiceButtonLabel();
    if (voiceoverStatus) {
      voiceoverStatus.textContent = isInReadingPhase
        ? '🔇 Voice-over stopped (music stays paused until reading ends)'
        : '🔇 Voice-over stopped';
    }

    if (resumeMusic && !isInReadingPhase) {
      resumeBgMusic();
    }
  }

  function speakShortPrompt(message, lang = 'en-IN', rate = 0.98) {
    if (!('speechSynthesis' in window) || !message) return;
    clearPendingSpeakTimeout();
    pauseBgMusic();
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = lang;
    utterance.rate = rate;
    const voice = getPreferredVoice(lang);
    if (voice) utterance.voice = voice;

    utterance.onend = () => {
      if (!isInReadingPhase && !isChapterVoiceOverMode) {
        resumeBgMusic();
      }
    };

    window.speechSynthesis.speak(utterance);
  }

  function speakChapterText(plainText, lang = 'en-IN', rate = 0.95, startIndex = 0) {
    if (!('speechSynthesis' in window) || !plainText) return;

    clearPendingSpeakTimeout();
    voiceLang = lang;
    voiceRate = rate;

    if (chapterSentences.length === 0) {
      chapterSentences = buildChapterSentences(plainText);
    }
    if (chapterSentences.length === 0) return;

    isVoicePausedByUser = true;
    isSpeakingChapter = false;
    window.speechSynthesis.cancel();

    const targetIdx = Math.max(0, Math.min(startIndex, chapterSentences.length - 1));
    resumeSpeakTimeout = setTimeout(() => {
      resumeSpeakTimeout = null;
      speakSentenceAt(targetIdx);
    }, 60);
  }

  function finishReadingPhaseAndResumeMusic() {
    isInReadingPhase = false;
    if (readingInterval) {
      clearInterval(readingInterval);
      readingInterval = null;
    }
    resetChapterVoiceOverState({ resumeMusic: true });
    const readingBox = document.getElementById('reading-box');
    if (readingBox) readingBox.classList.add('hidden');
  }

  if (toggleVoiceBtn) {
    toggleVoiceBtn.addEventListener('click', () => {
      if (isSpeakingChapter) {
        pauseChapterVoiceOver({ resumeMusic: false });
      } else if (currentPlainChapterText) {
        speakChapterText(currentPlainChapterText, voiceLang, voiceRate, currentSentenceIndex);
      }
    });
  }

  window.addEventListener('beforeunload', () => {
    resetChapterVoiceOverState({ resumeMusic: false });
  });

  function playSoundEffect(audioElement) {
    if (!audioElement) return;
    if (bgMusic && !bgMusic.paused) { bgMusic.volume = 0.2; }
    audioElement.currentTime = 0;
    audioElement.play().catch(err => console.log('SFX Play error:', err));
    audioElement.onended = () => {
      if (bgMusic && !isInReadingPhase && !isSpeakingChapter) {
        bgMusic.volume = 1.0;
      }
    };
  }

  function resetProgressSection() {
    if (progressSection) progressSection.classList.add('hidden');
    if (progressContent) progressContent.innerHTML = '';
  }

  function renderParticipantProgressData(data) {
    if (!progressSection || !progressContent) return;

    const progress = data && data.progress ? data.progress : null;
    const weakChapters = Array.isArray(data && data.weakChapters) ? data.weakChapters : [];
    const chapterSummary = Array.isArray(data && data.chapterSummary) ? data.chapterSummary : [];

    if (!progress || progress.totalAttempts === 0) {
      progressContent.innerHTML = `
        <div class="progress-overview-box">
          <div><strong>PIN #${escapeHtml(currentPlayerPin)}</strong> — First recorded attempt saved. Complete more chapter quizzes to build your weak-chapter map.</div>
        </div>
      `;
      progressSection.classList.remove('hidden');
      return;
    }

    const weakHtml = weakChapters.length > 0
      ? weakChapters.map(ch => `
          <div class="weak-chapter-card">
            <div class="weak-chapter-header">
              <span>${escapeHtml(ch.chapterTitle || ch.chapterId)} (${escapeHtml(ch.category || 'default')})</span>
              <span class="weak-pill">${escapeHtml(String(ch.accuracyPct))}% Acc</span>
            </div>
            <div>Attempts: <strong>${escapeHtml(String(ch.attemptsCount))}</strong> | Correct: <strong>${escapeHtml(String(ch.correctCount))}</strong> | Wrong: <strong>${escapeHtml(String(ch.wrongCount))}</strong></div>
            <div class="progress-tip">Recommended: Re-read this chapter and try a practice quiz to improve accuracy.</div>
          </div>
        `).join('')
      : `
          <div class="strong-notice">
            <strong>Great job!</strong> No weak chapters detected yet across your ${escapeHtml(String(chapterSummary.length))} tracked chapter(s). Keep practicing to maintain accuracy.
          </div>
        `;

    progressContent.innerHTML = `
      <div class="progress-overview-box">
        <div><strong>${escapeHtml(progress.name)}</strong> (#${escapeHtml(progress.pin)})</div>
        <div class="progress-metrics-row">
          <span>Total Attempts: <strong>${escapeHtml(String(progress.totalAttempts))}</strong></span>
          <span>Overall Accuracy: <strong>${escapeHtml(String(progress.overallAccuracyPct ?? 0))}%</strong></span>
          <span>Chapters Tracked: <strong>${escapeHtml(String(chapterSummary.length))}</strong></span>
        </div>
      </div>
      ${weakHtml}
    `;

    progressSection.classList.remove('hidden');
  }

  async function loadAndRenderParticipantProgress() {
    if (!progressSection || !progressContent) return;
    if (!currentPlayerName || !/^\d{4}$/.test(currentPlayerPin)) return;

    progressContent.innerHTML = `<p class="status-msg">Loading your progress and chapter recommendations...</p>`;
    progressSection.classList.remove('hidden');

    try {
      const params = new URLSearchParams({
        name: currentPlayerName,
        pin: currentPlayerPin
      });
      const res = await fetch(`/api/participants/progress?${params.toString()}`);
      const data = await res.json();

      if (!res.ok || !data.success) {
        progressContent.innerHTML = `<p class="status-msg">Could not load progress history right now.</p>`;
        return;
      }

      renderParticipantProgressData(data);
    } catch (err) {
      console.error('Error loading participant progress:', err);
      progressContent.innerHTML = `<p class="status-msg">Unable to fetch progress history.</p>`;
    }
  }

  function enterSessionLobby(roomId, name, pin) {
    if (bgMusic) {
      bgMusic.load();
    }

    currentRoomId = roomId;
    currentPlayerName = name;
    hasJoinedOnce = true;
    resetAttemptRecords();

    if (isChapterVoiceOverMode) {
      pauseBgMusic();
      const modeLabel = roomGameMode === 'chapter_paper' ? 'Chapter Paper Quiz' : 'Chapter Rapid Fire';
      speakShortPrompt(
        `Welcome ${name}. You have joined ${modeLabel}. Your chapter will be read aloud when the reading phase starts.`
      );
    } else if (bgMusic) {
      bgMusic.volume = 1.0;
      bgMusic.play().catch(err => console.log('Autoplay prevented:', err));
    }

    socket.emit('join_room', { roomId, name, pin });
    socket.emit('join_teacher_lobby', { roomId, name, pin });

    if (playerDisplayName) {
      playerDisplayName.textContent = `${name} (#${pin})`;
    }
    if (joinBox) joinBox.classList.add('hidden');
    if (waitingBox) waitingBox.classList.remove('hidden');
  }

  socket.on('connect', () => {
    if (hasJoinedOnce && currentRoomId && currentPlayerName && currentPlayerPin.length === 4) {
      socket.emit('join_room', { roomId: currentRoomId, name: currentPlayerName, pin: currentPlayerPin });
      socket.emit('join_teacher_lobby', { roomId: currentRoomId, name: currentPlayerName, pin: currentPlayerPin });
    }
  });

  if (joinBtn) {
    joinBtn.addEventListener('click', async () => {
      const roomId = roomInput ? roomInput.value.trim() : '';
      const name = nameInput ? nameInput.value.trim() : '';
      const email = emailInput ? emailInput.value.trim() : '';

      if (!roomId) {
        if (errorMsg) errorMsg.textContent = 'Invalid session link. Please re-scan the QR code.';
        return;
      }
      if (!name) {
        if (errorMsg) errorMsg.textContent = 'Please enter your full name.';
        return;
      }
      if (!/^\d{4}$/.test(currentPlayerPin)) {
        if (errorMsg) errorMsg.textContent = 'Please pick a 4-digit PIN using the keypad.';
        return;
      }
      if (awaitingNewEmailRegistration && !email) {
        if (errorMsg) errorMsg.textContent = 'New user found. Please enter your email address to complete registration.';
        return;
      }

      if (errorMsg) errorMsg.textContent = '';
      joinBtn.disabled = true;

      try {
        const payload = { name, pin: currentPlayerPin };
        if (awaitingNewEmailRegistration || email) {
          payload.email = email;
        }

        const res = await fetch('/api/participants/check-or-register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          if (data.requiresEmail && emailRegistrationBox) {
            awaitingNewEmailRegistration = true;
            emailRegistrationBox.classList.remove('hidden');
          } else {
            awaitingNewEmailRegistration = false;
            if (emailRegistrationBox) {
              emailRegistrationBox.classList.add('hidden');
            }
          }
          if (errorMsg) {
            errorMsg.textContent = data.message || 'Unable to verify or register participant.';
          }
          return;
        }

        if (!data.exists && data.requiresEmail) {
          awaitingNewEmailRegistration = true;
          if (emailRegistrationBox) {
            emailRegistrationBox.classList.remove('hidden');
          }
          if (emailInput) {
            emailInput.focus();
          }
          if (errorMsg) {
            errorMsg.textContent = data.message || 'New user found. Please enter your email address to complete registration.';
          }
          return;
        }

        if (data.isNewParticipant) {
          alert('Registration successful! Please remember the PIN for next time login, Click ok the proceed to the chapter study!');
        }

        awaitingNewEmailRegistration = false;
        if (emailRegistrationBox) {
          emailRegistrationBox.classList.add('hidden');
        }
        if (emailInput) {
          emailInput.value = '';
        }

        const verifiedName = data.participant?.name || name;
        enterSessionLobby(roomId, verifiedName, currentPlayerPin);
      } catch (err) {
        console.error('Participant check/register error:', err);
        if (errorMsg) {
          errorMsg.textContent = 'Server connection error. Please try again.';
        }
      } finally {
        joinBtn.disabled = false;
      }
    });
  }

  socket.on('lobby_update', (data) => {
    if (!hasJoinedOnce) return;
    if (data && data.mode) {
      roomGameMode = data.mode;
      isChapterVoiceOverMode = isChapterMode(roomGameMode);
      if (isChapterVoiceOverMode) pauseBgMusic();
    }
    if (data && data.totalQuestions) {
      const totalCountEl = document.getElementById('total-questions-count');
      if (totalCountEl) { totalCountEl.textContent = data.totalQuestions; }
    }
  });

  socket.on('joined_successfully', ({ roomId, name, mode }) => {
    if (playerDisplayName) {
      playerDisplayName.textContent = currentPlayerPin ? `${name} (#${currentPlayerPin})` : name;
    }
    if (joinBox) joinBox.classList.add('hidden');
    if (!isInReadingPhase && questionBox && questionBox.classList.contains('hidden') && scoreboardBox && scoreboardBox.classList.contains('hidden')) {
      if (waitingBox) waitingBox.classList.remove('hidden');
    }
    if (mode) {
      roomGameMode = mode;
      isChapterVoiceOverMode = isChapterMode(roomGameMode);
      if (isChapterVoiceOverMode) pauseBgMusic();
    }
  });

  socket.on('error_msg', (msg) => {
    if (errorMsg) errorMsg.textContent = msg;
  });

  socket.on('start_reading_phase', ({ chapterText, readingTime }) => {
    isInReadingPhase = true;
    hasSpokenChapterOnReadingStart = false;
    currentSentenceIndex = 0;
    isVoicePausedByUser = false;
    pauseBgMusic();

    if (joinBox) joinBox.classList.add('hidden');
    if (waitingBox) waitingBox.classList.add('hidden');
    if (questionBox) questionBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.add('hidden');

    const readingBox = document.getElementById('reading-box');
    if (readingBox) readingBox.classList.remove('hidden');

    const safeChapterText = normalizeChapterText(chapterText);
	const contentBox = document.getElementById('chapter-content-box');
    if (contentBox) contentBox.innerHTML = safeChapterText;

    currentPlainChapterText = htmlToPlainText(safeChapterText);
    chapterSentences = buildChapterSentences(currentPlainChapterText);
    updateVoiceButtonLabel();

    if (isChapterVoiceOverMode && currentPlainChapterText) {
      if (voiceoverBar) voiceoverBar.classList.remove('hidden');
      if (!hasSpokenChapterOnReadingStart) {
        hasSpokenChapterOnReadingStart = true;
        speakChapterText(currentPlainChapterText, 'en-IN', 0.95, 0);
      }
    } else if (voiceoverBar) {
      voiceoverBar.classList.add('hidden');
    }

    let timeLeft = readingTime || 300;
    const countdownEl = document.getElementById('reading-countdown');

    if (readingInterval) clearInterval(readingInterval);
    readingInterval = setInterval(() => {
      const mins = Math.floor(timeLeft / 60);
      const secs = timeLeft % 60;
      if (countdownEl) {
        countdownEl.textContent = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
      }

      if (timeLeft <= 0) {
        finishReadingPhaseAndResumeMusic();
      }
      timeLeft--;
    }, 1000);
  });

  socket.on('quiz_started', () => {
    resetAttemptRecords();
    finishReadingPhaseAndResumeMusic();
  });

  socket.on('display_question', (data) => {
    finishReadingPhaseAndResumeMusic();
    selectedBtnRef = null;
    resetExplanationBox();

    if (paperInterval) clearInterval(paperInterval);
    if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

    if (waitingBox) waitingBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.add('hidden');
    if (questionBox) questionBox.classList.remove('hidden');

    if (timerContainer) { timerContainer.style.display = 'flex'; }

    const parsed = splitQuestionAndExplanation(data.question);
    currentQuestionExplanation = parsed.explanation;

    recordDisplayedQuestion({
      key: `q-${data.questionNumber}::${parsed.question}`,
      qNumber: data.questionNumber,
      question: parsed.question,
      options: data.options,
      explanation: parsed.explanation
    });

    if (answerStatus) answerStatus.textContent = '';
    if (questionText) questionText.textContent = `Q${data.questionNumber}: ${parsed.question}`;

    if (optionsContainer) {
      optionsContainer.innerHTML = '';
      data.options.forEach((opt, index) => {
        const btn = document.createElement('button');
        btn.className = 'option-btn';
        btn.dataset.baseLabel = opt;
        btn.textContent = opt;
        btn.addEventListener('click', () => submitAnswer(index, btn));
        optionsContainer.appendChild(btn);
      });
    }
  });

  socket.on('next_rapid_question', (data) => {
    const parsed = splitQuestionAndExplanation(data.question);
    const questionKey = `${data.questionIndex}::${parsed.question}`;
    const isSameQuestion = (questionKey === lastRenderedRapidQuestionKey) && questionBox && !questionBox.classList.contains('hidden');
    lastRenderedRapidQuestionKey = questionKey;

    finishReadingPhaseAndResumeMusic();

    if (paperInterval) clearInterval(paperInterval);
    if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

    const totalCountEl = document.getElementById('total-questions-count');
    if (totalCountEl && data.total) { totalCountEl.textContent = data.total; }

    if (waitingBox) waitingBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.add('hidden');
    if (questionBox) questionBox.classList.remove('hidden');

    if (timerContainer) { timerContainer.style.display = 'flex'; }

    if (isSameQuestion && optionsContainer && optionsContainer.children.length > 0) {
      return;
    }

    selectedBtnRef = null;
    currentQuestionExplanation = parsed.explanation;
    resetExplanationBox();
    if (answerStatus) answerStatus.textContent = '';
    if (questionText) questionText.textContent = `Q${data.questionIndex}/${data.total}: ${parsed.question}`;

    recordDisplayedQuestion({
      key: questionKey,
      qNumber: data.questionIndex,
      question: parsed.question,
      options: data.options,
      explanation: parsed.explanation
    });

    if (optionsContainer) {
      optionsContainer.innerHTML = '';
      data.options.forEach((opt, index) => {
        const btn = document.createElement('button');
        btn.className = 'option-btn';
        btn.dataset.baseLabel = opt;
        btn.textContent = opt;
        btn.addEventListener('click', () => submitRapidAnswer(index, btn));
        optionsContainer.appendChild(btn);
      });
    }
  });

  function submitAnswer(selectedIndex, clickedBtn) {
    selectedBtnRef = clickedBtn;
    recordSelectedOption(selectedIndex);

    const buttons = optionsContainer.querySelectorAll('button');
    buttons.forEach(btn => btn.disabled = true);
    clickedBtn.style.backgroundColor = '#fef3c7';
    clickedBtn.style.color = '#78350f';
    clickedBtn.style.borderColor = '#f59e0b';

    socket.emit('submit_answer', { roomId: currentRoomId, selectedOption: selectedIndex });
  }

  function submitRapidAnswer(selectedIndex, clickedBtn) {
    selectedBtnRef = clickedBtn;
    recordSelectedOption(selectedIndex);

    const buttons = optionsContainer.querySelectorAll('button');
    buttons.forEach(btn => btn.disabled = true);
    clickedBtn.style.backgroundColor = '#fef3c7';
    clickedBtn.style.color = '#78350f';
    clickedBtn.style.borderColor = '#f59e0b';

    socket.emit('submit_rapid_answer', { roomId: currentRoomId, optionIndex: selectedIndex });
  }

  socket.on('display_paper_quiz', ({ questions }) => {
    finishReadingPhaseAndResumeMusic();
    resetExplanationBox();
    resetAttemptRecords();

    if (waitingBox) waitingBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.add('hidden');
    if (questionBox) questionBox.classList.remove('hidden');

    const safeQuestions = Array.isArray(questions) ? questions : [];
    paperStartTime = Date.now();

    attemptRecords = safeQuestions.map((q, idx) => {
      const parsed = splitQuestionAndExplanation(q.question);
      return {
        key: `paper-${idx}::${parsed.question}`,
        qNumber: idx + 1,
        question: parsed.question,
        options: Array.isArray(q.options) ? [...q.options] : [],
        explanation: parsed.explanation,
        selectedIndex: null,
        correctIndex: typeof q.answer === 'number' ? q.answer : null,
        isCorrect: null
      };
    });

    if (timerContainer) { timerContainer.style.display = 'none'; }
    if (paperTimerContainer) {
      paperTimerContainer.classList.remove('hidden');
      paperTimerContainer.style.display = 'block';
    }

    let paperTimeLeft = Math.max(safeQuestions.length * 30, 120);

    if (paperInterval) {
      clearInterval(paperInterval);
      paperInterval = null;
    }

    if (paperTimerDisplay) {
      const initMins = Math.floor(paperTimeLeft / 60);
      const initSecs = paperTimeLeft % 60;
      paperTimerDisplay.textContent = `${initMins.toString().padStart(2, '0')}:${initSecs.toString().padStart(2, '0')}`;
    }

    function submitPaperAnswers(forceSubmit = false) {
      if (paperInterval) {
        clearInterval(paperInterval);
        paperInterval = null;
      }
      if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

      const userAnswers = {};
      let answeredCount = 0;

      safeQuestions.forEach((_, qIndex) => {
        const selected = document.querySelector(`input[name="paper-q-${qIndex}"]:checked`);
        const parsedVal = selected ? parseInt(selected.value, 10) : null;
        userAnswers[qIndex] = parsedVal;
        if (parsedVal !== null) answeredCount++;

        if (attemptRecords[qIndex]) {
          attemptRecords[qIndex].selectedIndex = parsedVal;
          const correctIdx = attemptRecords[qIndex].correctIndex;
          if (typeof correctIdx === 'number') {
            attemptRecords[qIndex].isCorrect = parsedVal === null ? null : parsedVal === correctIdx;
          }
        }
      });

      if (!forceSubmit && answeredCount === 0 && !confirm('You have not answered any questions. Do you still want to submit?')) {
        return;
      }

      const timeTaken = Math.floor((Date.now() - paperStartTime) / 1000);

      socket.emit('submit_paper_answers', {
        roomId: currentRoomId,
        answers: userAnswers,
        timeTaken: timeTaken
      });
    }

    paperInterval = setInterval(() => {
      paperTimeLeft--;
      const displaySecs = Math.max(0, paperTimeLeft);
      const mins = Math.floor(displaySecs / 60);
      const secs = displaySecs % 60;
      if (paperTimerDisplay) {
        paperTimerDisplay.textContent = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
      }
      if (paperTimeLeft <= 0) {
        clearInterval(paperInterval);
        paperInterval = null;
        submitPaperAnswers(true);
      }
    }, 1000);

    if (questionText) {
      questionText.innerHTML = `
        <h3 style="color: #004c8f; text-align: center; margin-bottom: 4px;">📝 NEET Chapter Paper Exam</h3>
        <p style="text-align: center; font-size: 12px; color: #475569; margin: 0;">Marking Scheme: +4 Correct | -1 Incorrect | 0 Unanswered</p>
      `;
    }

    let htmlContent = '';
    safeQuestions.forEach((q, qIndex) => {
      const parsed = splitQuestionAndExplanation(q.question);
      const optionsHtml = (q.options || []).map((opt, optIdx) => `
        <label style="display: block; margin: 6px 0; cursor: pointer; padding: 8px 12px; background: #ffffff; border-radius: 4px; border: 1px solid #cbd5e1; font-size: 13px;">
          <input type="radio" name="paper-q-${qIndex}" value="${optIdx}" style="margin-right: 8px;"> ${escapeHtml(opt)}
        </label>
      `).join('');

      htmlContent += `
        <div style="background: #f8fafc; padding: 14px; margin-bottom: 14px; border-radius: 4px; border: 1px solid #e2e8f0;">
          <p style="margin-top: 0; font-weight: 600; font-size: 13px;">Q${qIndex + 1}: ${escapeHtml(parsed.question)}</p>
          ${optionsHtml}
        </div>
      `;
    });

    htmlContent += `<button type="button" id="submit-paper-btn" style="background-color: #16a34a; margin-top: 10px;">Submit Paper</button>`;
    if (optionsContainer) {
      optionsContainer.innerHTML = htmlContent;
    }

    const submitPaperBtn = document.getElementById('submit-paper-btn');
    if (submitPaperBtn) {
      submitPaperBtn.addEventListener('click', () => submitPaperAnswers(false));
    }
  });

  socket.on('paper_submitted_success', ({ score, total, correctCount, wrongCount, timeTaken }) => {
    if (paperInterval) clearInterval(paperInterval);
    if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

    if (questionBox) questionBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.remove('hidden');

    const manualNotice = document.getElementById('manual-wait-notice');
    if (manualNotice) manualNotice.classList.add('hidden');

    const myScoreEl = document.getElementById('my-score');
    if (myScoreEl) myScoreEl.textContent = score;

    const myTotalTimeEl = document.getElementById('my-total-time');
    if (myTotalTimeEl) myTotalTimeEl.textContent = timeTaken || 0;

    const maxScore = total * NEET_MARKS_CORRECT;
    const breakdown = (typeof correctCount === 'number' && typeof wrongCount === 'number')
      ? ` (${correctCount} Correct, ${wrongCount} Wrong)`
      : '';

    if (answerStatus) {
      answerStatus.textContent = `NEET Exam Completed! Score: ${score} / ${maxScore}${breakdown}.`;
    }
    const scoreboardTitle = document.getElementById('scoreboard-title');
    if (scoreboardTitle) scoreboardTitle.textContent = 'NEET Exam Completed Successfully';

    renderQuizSummary();
    loadAndRenderParticipantProgress();
  });

  socket.on('answer_confirmed', ({ isCorrect, correctAnswer } = {}) => {
    if (isCorrect === true) {
      if (answerStatus) answerStatus.textContent = `✓ Correct Answer (+${NEET_MARKS_CORRECT} pts)`;
      playSoundEffect(correctSfx);
    } else if (isCorrect === false) {
      if (answerStatus) answerStatus.textContent = `✗ Incorrect Answer (${NEET_MARKS_WRONG} pt)`;
      playSoundEffect(wrongSfx);
    }
    recordAnswerOutcome(isCorrect === true, correctAnswer);
    applyAnswerHighlight(isCorrect === true, correctAnswer);
    revealExplanationBox();
  });

  socket.on('answer_feedback', ({ correct, correctAnswer, score, earned }) => {
    if (correct) {
      if (answerStatus) answerStatus.textContent = `✓ Correct Answer (+${earned} pts)`;
      playSoundEffect(correctSfx);
    } else {
      if (answerStatus) answerStatus.textContent = `✗ Incorrect Answer (${earned} pt)`;
      playSoundEffect(wrongSfx);
    }
    recordAnswerOutcome(Boolean(correct), correctAnswer);
    applyAnswerHighlight(Boolean(correct), correctAnswer);
    revealExplanationBox();

    const liveScoreEl = document.getElementById('live-my-score');
    if (liveScoreEl && score !== undefined) { liveScoreEl.textContent = score; }

    const myScoreEl = document.getElementById('my-score');
    if (myScoreEl && score !== undefined) { myScoreEl.textContent = score; }
  });

  socket.on('timer_tick', (timeLeft) => {
    if (!paperInterval && timerDisplay) { timerDisplay.textContent = timeLeft; }
  });

  socket.on('leaderboard_data', (leaderboard) => {
    if (paperInterval) clearInterval(paperInterval);
    if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

    if (questionBox) questionBox.classList.add('hidden');
    if (waitingBox) waitingBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.remove('hidden');

    const manualNotice = document.getElementById('manual-wait-notice');
    if (manualNotice) {
      manualNotice.classList.toggle('hidden', roomGameMode !== 'manual');
    }

    const me = leaderboard.find(p => p.id === socket.id);
    if (me) {
      const myScoreEl = document.getElementById('my-score');
      if (myScoreEl) myScoreEl.textContent = me.score;
    }

    if (scoreList) {
      scoreList.innerHTML = leaderboard.map((p, index) => {
        const isMe = p.id === socket.id;
        return `
          <li style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; margin: 4px 0; border-radius: 4px; ${isMe ? 'font-weight: 600; background: #e0f2fe; border: 1px solid #7dd3fc;' : 'background: #f8fafc;'}">
            <span><strong>#${index + 1}</strong> ${escapeHtml(p.name)} ${isMe ? '(You)' : ''}</span>
            <span><strong>${p.score}</strong> pts</span>
          </li>
        `;
      }).join('');
    }
  });

  socket.on('participant_final_results', (leaderboard) => {
    isInReadingPhase = false;
    lastRenderedRapidQuestionKey = '';
    resetChapterVoiceOverState({ resumeMusic: false });
    if (paperInterval) clearInterval(paperInterval);
    if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

    if (questionBox) questionBox.classList.add('hidden');
    if (waitingBox) waitingBox.classList.add('hidden');
    if (scoreboardBox) scoreboardBox.classList.remove('hidden');

    const manualNotice = document.getElementById('manual-wait-notice');
    if (manualNotice) manualNotice.classList.add('hidden');

    const myIndex = leaderboard.findIndex(p => p.id === socket.id);
    const me = leaderboard[myIndex] || { score: 0, totalTime: 0 };

    const myScoreEl = document.getElementById('my-score');
    if (myScoreEl) myScoreEl.textContent = me.score;

    const myTotalTimeEl = document.getElementById('my-total-time');
    if (myTotalTimeEl) myTotalTimeEl.textContent = me.totalTime || 0;

    const scoreboardTitle = document.getElementById('scoreboard-title');
    if (scoreboardTitle) scoreboardTitle.textContent = `🎉 NEET Assessment Finished: Rank #${myIndex + 1} 🎉`;

    if (scoreList) {
      scoreList.innerHTML = leaderboard.map((p, index) => {
        const isMe = p.id === socket.id;
        let rankBadge = `#${index + 1}`;
        if (index === 0) rankBadge = '🥇 1st';
        if (index === 1) rankBadge = '🥈 2nd';
        if (index === 2) rankBadge = '🥉 3rd';

        return `
          <li style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; margin: 4px 0; border-radius: 4px; ${isMe ? 'font-weight: 700; background: #e0f2fe; border: 1px solid #38bdf8;' : 'background: #f8fafc;'}">
            <div>
              <span style="display: inline-block; width: 55px; font-weight: bold; color: ${index < 3 ? '#b45309' : '#334155'};">${rankBadge}</span>
              <span>${escapeHtml(p.name)} ${isMe ? '(You)' : ''}</span>
            </div>
            <div style="text-align: right;">
              <strong style="color: #004c8f;">${p.score}</strong> pts
              <span style="font-size: 11px; color: #64748b; display: block;">(${p.totalTime || 0}s)</span>
            </div>
          </li>
        `;
      }).join('');
    }

    renderQuizSummary();
    loadAndRenderParticipantProgress();
  });

  socket.on('quiz_ended', () => {
    isInReadingPhase = false;
    lastRenderedRapidQuestionKey = '';
    resetChapterVoiceOverState({ resumeMusic: false });
    if (paperInterval) clearInterval(paperInterval);
    if (paperTimerContainer) paperTimerContainer.classList.add('hidden');

    if (bgMusic) {
      bgMusic.pause();
      bgMusic.currentTime = 0;
    }
  });
});

function normalizeChapterText(rawText) {
    return String(rawText || '')
      .replace(/\r\n/g, '\n')
      .replace(/\\n/g, '\n');
  }

  function htmlToPlainText(htmlOrText) {
    const normalized = normalizeChapterText(htmlOrText);
    const temp = document.createElement('div');
    temp.innerHTML = normalized;
    return (temp.textContent || temp.innerText || '').replace(/\s+/g, ' ').trim();
  }
  
  