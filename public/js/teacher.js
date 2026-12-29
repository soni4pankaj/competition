// --- Teacher Dashboard & Socket Room Management Script ---

window.teacherChaptersMap = window.teacherChaptersMap || {};
window.teacherQuestionsMap = window.teacherQuestionsMap || {};

const VALID_TEACHER_PERMISSIONS = ['nil', 'edit', 'delete', 'all'];

function normalizeTeacherPermission(perm) {
  const val = String(perm || 'nil').trim().toLowerCase();
  return VALID_TEACHER_PERMISSIONS.includes(val) ? val : 'nil';
}

function getTeacherPermissionFlags(user = null) {
  const storedUser = user || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const role = String(storedUser.role || 'teacher').trim().toLowerCase();

  if (role === 'admin') {
    return { perm: 'all', canEdit: true, canDelete: true };
  }

  const perm = normalizeTeacherPermission(storedUser.teacherPermission);
  return {
    perm,
    canEdit: perm === 'edit' || perm === 'all',
    canDelete: perm === 'delete' || perm === 'all'
  };
}

function updateTeacherPermissionBadge(user = null) {
  const badge = document.getElementById('teacher-permission-badge');
  if (!badge) return;

  const storedUser = user || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const role = String(storedUser.role || 'teacher').trim().toLowerCase();
  const { perm } = getTeacherPermissionFlags(storedUser);

  const label = role === 'admin' ? 'ADMIN' : perm.toUpperCase();
  badge.textContent = `Perm: ${label}`;
}

function normalizeChapterText(rawText) {
  return String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\\n/g, '\n');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function syncManageDeleteButtonState() {
  const deleteBtn = document.getElementById('teacher-delete-questions-btn');
  if (!deleteBtn) return;
  const { canDelete } = getTeacherPermissionFlags();
  deleteBtn.disabled = !canDelete;
}

async function populateManageChapterDropdown(topic, selectedChapterId = 'all') {
  const chapterSelect = document.getElementById('teacher-manage-chapter-select');
  const deleteBtn = document.getElementById('teacher-delete-questions-btn');

  if (!chapterSelect) return;

  chapterSelect.innerHTML = '<option value="all">-- All Chapters --</option>';
  chapterSelect.value = 'all';
  chapterSelect.disabled = true;
  if (deleteBtn) deleteBtn.disabled = true;

  if (!topic) return;

  try {
    const res = await fetch(`/api/chapters?topic=${encodeURIComponent(topic)}`);
    const data = await res.json();
    const chapters = data.success && Array.isArray(data.chapters)
      ? data.chapters.filter(c => c.topic === topic)
      : [];

    chapterSelect.innerHTML =
      '<option value="all">-- All Chapters --</option>' +
      chapters
        .map(c => `<option value="${escapeHtml(c.chapterId)}">${escapeHtml(c.title)}</option>`)
        .join('');

    const validSelection = chapters.some(c => c.chapterId === selectedChapterId)
      ? selectedChapterId
      : 'all';
    chapterSelect.value = validSelection;
    chapterSelect.disabled = false;
  } catch (err) {
    console.error('Failed to load chapters for question manager:', err);
    chapterSelect.disabled = false;
  } finally {
    syncManageDeleteButtonState();
  }
}

async function loadTeacherData() {
  try {
    const response = await fetch('/api/current-user');
    const data = await response.json();

    if (data.success && data.user) {
      const existing = JSON.parse(localStorage.getItem('currentUser') || '{}');
      const mergedUser = {
        ...existing,
        ...data.user,
        assignedTopics: data.user.assignedTopics || existing.assignedTopics || ['default'],
        teacherPermission: normalizeTeacherPermission(
          data.user.teacherPermission ?? existing.teacherPermission
        )
      };
      localStorage.setItem('currentUser', JSON.stringify(mergedUser));
      updateTeacherPermissionBadge(mergedUser);
      syncManageDeleteButtonState();

      const assignedTopics = mergedUser.assignedTopics;
      const topicSelect = document.getElementById('topicSelect');
      if (topicSelect) {
        topicSelect.innerHTML = '';
        assignedTopics.forEach(topic => {
          const option = document.createElement('option');
          option.value = topic;
          option.textContent = topic;
          topicSelect.appendChild(option);
        });
      }
    }
  } catch (err) {
    console.error('Failed to load teacher session data:', err);
  }
}

document.addEventListener('DOMContentLoaded', loadTeacherData);

// Fetch latest user details from backend to ensure assigned topics & permission are up to date
async function refreshTeacherProfile() {
  const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
  if (!currentUser.username) return;

  try {
    const meRes = await fetch('/api/current-user');
    if (!meRes.ok) return;

    const meData = await meRes.json();
    if (!meData.success || !meData.user) return;

    const freshUser = meData.user;
    currentUser.role = freshUser.role || currentUser.role || 'teacher';
    currentUser.assignedTopics = freshUser.assignedTopics || currentUser.assignedTopics || ['default'];
    currentUser.teacherPermission = normalizeTeacherPermission(
      freshUser.teacherPermission ?? currentUser.teacherPermission
    );
    localStorage.setItem('currentUser', JSON.stringify(currentUser));
    updateTeacherPermissionBadge(currentUser);
    syncManageDeleteButtonState();

    if (typeof initTeacherDashboard === 'function') {
      initTeacherDashboard(currentUser);
    }

    const manageTopicSelect = document.getElementById('teacher-manage-topic-select');
    const manageChapterSelect = document.getElementById('teacher-manage-chapter-select');
    const tbody = document.getElementById('teacher-questions-table-body');
    if (manageTopicSelect && manageTopicSelect.value && tbody && !tbody.textContent.includes('Select a topic')) {
      loadQuestionsForTopic(
        manageTopicSelect.value,
        manageChapterSelect ? manageChapterSelect.value : 'all'
      );
    }

    const chaptersTopicSelect = document.getElementById('chapters-manage-topic-select');
    loadChapters(chaptersTopicSelect ? chaptersTopicSelect.value : '');
  } catch (err) {
    console.error('Failed to refresh teacher profile:', err);
  }
}

function showRoomWarning(msg, anchorBtn = null) {
  const lobbyCard = document.getElementById('teacher-lobby-card');
  if (lobbyCard) lobbyCard.classList.add('hidden');

  let warnEl = document.getElementById('room-mcq-warning');
  if (!warnEl && anchorBtn && anchorBtn.parentNode) {
    warnEl = document.createElement('p');
    warnEl.id = 'room-mcq-warning';
    warnEl.className = 'text-xs text-rose-400 font-medium mt-2';
    anchorBtn.parentNode.appendChild(warnEl);
  }
  if (warnEl) warnEl.textContent = msg;
  alert(msg);
}

function clearRoomWarning() {
  const warnEl = document.getElementById('room-mcq-warning');
  if (warnEl) warnEl.textContent = '';
}

function setExcelStatus(message, tone = 'neutral') {
  const statusEl = document.getElementById('excel-upload-status');
  if (!statusEl) return;

  statusEl.textContent = message || '';
  statusEl.className = 'text-xs';
  if (tone === 'success') {
    statusEl.classList.add('text-emerald-400', 'font-medium');
  } else if (tone === 'error') {
    statusEl.classList.add('text-rose-400', 'font-medium');
  } else {
    statusEl.classList.add('text-slate-400');
  }
}

async function populateExcelChapterDropdown(topic) {
  const chapterSelect = document.getElementById('excel-chapter-select');
  const fileInput = document.getElementById('excel-file-input');
  const uploadBtn = document.getElementById('excel-upload-btn');

  if (!chapterSelect) return;

  chapterSelect.innerHTML = '<option value="">-- Select Chapter --</option>';
  chapterSelect.value = '';
  if (fileInput) {
    fileInput.value = '';
    fileInput.disabled = true;
  }
  if (uploadBtn) uploadBtn.disabled = true;

  if (!topic) {
    chapterSelect.disabled = true;
    setExcelStatus('');
    return;
  }

  chapterSelect.disabled = true;
  setExcelStatus('Loading chapters for selected topic...');

  try {
    const res = await fetch(`/api/chapters?topic=${encodeURIComponent(topic)}`);
    const data = await res.json();
    const chapters = data.success && Array.isArray(data.chapters)
      ? data.chapters.filter(c => c.topic === topic)
      : [];

    if (chapters.length === 0) {
      chapterSelect.innerHTML = '<option value="">-- No Chapters Found (Add Chapter First) --</option>';
      chapterSelect.disabled = true;
      setExcelStatus('No chapters found for this topic. Please add a chapter first.', 'error');
      return;
    }

    chapterSelect.innerHTML = '<option value="">-- Select Chapter --</option>' +
      chapters.map(c => `<option value="${escapeHtml(c.chapterId)}">${escapeHtml(c.title)}</option>`).join('');
    chapterSelect.disabled = false;
    setExcelStatus('Select a chapter to enable Excel file upload.');
  } catch (err) {
    console.error('Failed to load chapters for Excel upload:', err);
    chapterSelect.disabled = true;
    setExcelStatus('Error loading chapters for selected topic.', 'error');
  }
}

function syncExcelUploadState() {
  const topicSelect = document.getElementById('excel-topic-select');
  const chapterSelect = document.getElementById('excel-chapter-select');
  const fileInput = document.getElementById('excel-file-input');
  const uploadBtn = document.getElementById('excel-upload-btn');

  if (!topicSelect || !chapterSelect || !fileInput || !uploadBtn) return;

  const hasTopic = Boolean(topicSelect.value);
  const hasChapter = Boolean(chapterSelect.value);
  const hasFile = Boolean(fileInput.files && fileInput.files.length > 0);

  chapterSelect.disabled = !hasTopic;
  fileInput.disabled = !(hasTopic && hasChapter);
  uploadBtn.disabled = !(hasTopic && hasChapter && hasFile);
}

// Global Teacher Dashboard Initialization (Restricted to assigned topics only)
window.initTeacherDashboard = function(user) {
  const topics = user && user.assignedTopics && user.assignedTopics.length > 0 ? user.assignedTopics : ['default'];
  updateTeacherPermissionBadge(user);
  syncManageDeleteButtonState();

  const topicSelect = document.getElementById('teacher-topic-select');
  if (topicSelect) {
    topicSelect.innerHTML = '';
    topics.forEach(topic => {
      topicSelect.innerHTML += `<option value="${escapeHtml(topic)}">${escapeHtml(topic)}</option>`;
    });
  }

  const manageTopicSelect = document.getElementById('teacher-manage-topic-select');
  const manageChapterSelect = document.getElementById('teacher-manage-chapter-select');
  if (manageTopicSelect) {
    const prevManageTopic = manageTopicSelect.value;
    const prevManageChapter = manageChapterSelect ? manageChapterSelect.value : 'all';

    manageTopicSelect.innerHTML = '';
    topics.forEach(topic => {
      manageTopicSelect.innerHTML += `<option value="${escapeHtml(topic)}">${escapeHtml(topic)}</option>`;
    });

    const initialManageTopic = (prevManageTopic && topics.includes(prevManageTopic))
      ? prevManageTopic
      : (topics[0] || '');
    manageTopicSelect.value = initialManageTopic;
    populateManageChapterDropdown(
      initialManageTopic,
      initialManageTopic === prevManageTopic ? prevManageChapter : 'all'
    );
  }

  const chaptersTopicSelect = document.getElementById('chapters-manage-topic-select');
  if (chaptersTopicSelect) {
    const prevChapterTopic = chaptersTopicSelect.value;
    chaptersTopicSelect.innerHTML = '<option value="">-- Select Topic --</option>' +
      topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');

    const initialTopic = (prevChapterTopic && topics.includes(prevChapterTopic))
      ? prevChapterTopic
      : (topics[0] || '');
    chaptersTopicSelect.value = initialTopic;
    loadChapters(initialTopic);
  }

  const excelTopicSelect = document.getElementById('excel-topic-select');
  if (excelTopicSelect) {
    const previousExcelTopic = excelTopicSelect.value;
    excelTopicSelect.innerHTML = '<option value="">-- Select Topic --</option>' +
      topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');

    if (previousExcelTopic && topics.includes(previousExcelTopic)) {
      excelTopicSelect.value = previousExcelTopic;
      populateExcelChapterDropdown(previousExcelTopic);
    } else {
      excelTopicSelect.value = '';
      populateExcelChapterDropdown('');
    }
  }

  const modalChapterTopic = document.getElementById('modal-chapter-topic');
  if (modalChapterTopic) {
    modalChapterTopic.innerHTML = topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  }

  const modalQuestionTopic = document.getElementById('modal-question-topic');
  if (modalQuestionTopic) {
    modalQuestionTopic.innerHTML = topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  }

  // Sync Topic & Multi-Chapter PDF Report dropdown (public/js/topic-report.js)
  if (typeof window.syncReportTopics === 'function') {
    window.syncReportTopics(topics);
  }

  const modeSelect = document.getElementById('teacher-mode-select');
  if (modeSelect && modeSelect.value.startsWith('chapter_') && topicSelect && topicSelect.value) {
    updateChapterDropdownForSession(topicSelect.value);
  }
};

document.addEventListener('DOMContentLoaded', () => {
  refreshTeacherProfile();

  const chaptersTopicSelect = document.getElementById('chapters-manage-topic-select');
  if (chaptersTopicSelect) {
    chaptersTopicSelect.addEventListener('change', (e) => {
      loadChapters(e.target.value);
    });
  }

  const manageTopicSelect = document.getElementById('teacher-manage-topic-select');
  const manageChapterSelect = document.getElementById('teacher-manage-chapter-select');
  const deleteQuestionsBtn = document.getElementById('teacher-delete-questions-btn');

  if (manageTopicSelect) {
    manageTopicSelect.addEventListener('change', (e) => {
      populateManageChapterDropdown(e.target.value, 'all');
    });
  }

  if (manageChapterSelect) {
    manageChapterSelect.addEventListener('change', () => {
      syncManageDeleteButtonState();
    });
  }

  if (deleteQuestionsBtn) {
    deleteQuestionsBtn.addEventListener('click', async () => {
      const { canDelete } = getTeacherPermissionFlags();
      if (!canDelete) {
        alert('You do not have Delete permission for questions.');
        return;
      }

      const topic = manageTopicSelect ? manageTopicSelect.value : '';
      const chapterId = manageChapterSelect ? manageChapterSelect.value : 'all';
      const chapterLabel = manageChapterSelect && manageChapterSelect.selectedOptions[0]
        ? manageChapterSelect.selectedOptions[0].textContent
        : 'All Chapters';

      if (!topic) return;

      const scopeText = chapterId && chapterId !== 'all'
        ? `topic "${topic}" and chapter "${chapterLabel}"`
        : `ALL chapters under topic "${topic}"`;

      if (!confirm(`Delete all questions in ${scopeText}? This cannot be undone.`)) {
        return;
      }

      deleteQuestionsBtn.disabled = true;
      try {
        const query = chapterId && chapterId !== 'all'
          ? `?chapterId=${encodeURIComponent(chapterId)}`
          : '';
        const res = await fetch(`/api/topics/${encodeURIComponent(topic)}/questions${query}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chapterId })
        });
        const data = await res.json();

        if (res.ok && data.success) {
          alert(data.message || 'Questions deleted successfully.');
          loadQuestionsForTopic(topic, chapterId);
        } else {
          alert(data.message || 'Failed to delete questions.');
        }
      } catch (err) {
        console.error('Bulk delete failed:', err);
        alert('Error deleting questions.');
      } finally {
        syncManageDeleteButtonState();
      }
    });
  }

  const createRoomBtn = document.getElementById('create-room-btn');
  if (createRoomBtn) {
    const newBtn = createRoomBtn.cloneNode(true);
    createRoomBtn.parentNode.replaceChild(newBtn, createRoomBtn);

    newBtn.addEventListener('click', async () => {
      clearRoomWarning();

      const topicSelect = document.getElementById('teacher-topic-select');
      const selectedTopic = topicSelect ? topicSelect.value : 'default';
      const selectedMode = document.getElementById('teacher-mode-select').value;
      const isChapterMode = selectedMode.startsWith('chapter_');
      const selectedChapter = isChapterMode
        ? (document.getElementById('teacher-chapter-select')?.value || '')
        : null;

      if (isChapterMode && !selectedChapter) {
        showRoomWarning(
          'MCQ assessment is not available: no chapter is selected for this topic. Please add a chapter and create MCQ assessment before launching the QR.',
          newBtn
        );
        return;
      }

      try {
        const res = await fetch(`/api/topics/${encodeURIComponent(selectedTopic)}/questions`);
        const data = await res.json();
        const topicQuestions = data.success && Array.isArray(data.questions) ? data.questions : [];

        const matchingQuestions = isChapterMode && selectedChapter
          ? topicQuestions.filter(q => q.chapterId === selectedChapter)
          : topicQuestions;

        if (!matchingQuestions || matchingQuestions.length === 0) {
          showRoomWarning(
            'MCQ assessment is not available. Please create MCQ assessment before launching the QR.',
            newBtn
          );
          return;
        }

        window.currentRoomId = 'room_' + Math.random().toString(36).substring(2, 8);

        document.getElementById('teacher-lobby-card').classList.remove('hidden');
        document.getElementById('qr-code-section').classList.remove('hidden');
        document.getElementById('start-quiz-session-btn').classList.remove('hidden');
        document.getElementById('lobby-qr-img').src = '';
        document.getElementById('lobby-student-count').textContent = '0';
        document.getElementById('lobby-student-list').innerHTML = '';

        if (typeof socket === 'undefined') {
          window.socket = io();
        }

        socket.emit('create_teacher_room', {
          roomId: window.currentRoomId,
          category: selectedTopic,
          mode: selectedMode,
          chapterId: selectedChapter
        });
      } catch (err) {
        console.error('Failed to check MCQ assessment availability:', err);
        showRoomWarning(
          'Unable to verify MCQ assessment availability. Please try again.',
          newBtn
        );
      }
    });
  }

  const showQuestionsBtn = document.getElementById('teacher-show-questions-btn');
  if (showQuestionsBtn) {
    showQuestionsBtn.onclick = async () => {
      const topic = manageTopicSelect ? manageTopicSelect.value : 'default';
      const chapterId = manageChapterSelect ? manageChapterSelect.value : 'all';
      loadQuestionsForTopic(topic, chapterId);
    };
  }

  const openAddBtn = document.getElementById('teacher-open-add-modal-btn');
  if (openAddBtn) {
    openAddBtn.onclick = () => {
      openQuestionModal();
    };
  }

  const excelTopicSelect = document.getElementById('excel-topic-select');
  const excelChapterSelect = document.getElementById('excel-chapter-select');
  const excelFileInput = document.getElementById('excel-file-input');
  const excelUploadBtn = document.getElementById('excel-upload-btn');

  if (excelTopicSelect) {
    excelTopicSelect.addEventListener('change', async (e) => {
      await populateExcelChapterDropdown(e.target.value);
      syncExcelUploadState();
    });
  }

  if (excelChapterSelect) {
    excelChapterSelect.addEventListener('change', () => {
      syncExcelUploadState();
      if (excelTopicSelect.value && excelChapterSelect.value) {
        setExcelStatus('Topic and chapter selected. Choose an Excel file to upload.');
      }
    });
  }

  if (excelFileInput) {
    excelFileInput.addEventListener('change', () => {
      syncExcelUploadState();
    });
  }

  if (excelUploadBtn) {
    excelUploadBtn.addEventListener('click', async () => {
      const topic = excelTopicSelect ? excelTopicSelect.value : '';
      const chapterId = excelChapterSelect ? excelChapterSelect.value : '';
      const file = excelFileInput && excelFileInput.files ? excelFileInput.files[0] : null;

      if (!topic || !chapterId) {
        setExcelStatus('Please select both a Topic and a Chapter first.', 'error');
        syncExcelUploadState();
        return;
      }

      if (!file) {
        setExcelStatus('Please select an Excel file (.xlsx, .xls, or .csv) first.', 'error');
        syncExcelUploadState();
        return;
      }

      const formData = new FormData();
      formData.append('file', file);
      formData.append('chapterId', chapterId);

      excelUploadBtn.disabled = true;
      excelUploadBtn.textContent = 'Uploading...';
      setExcelStatus(`Uploading MCQs to "${topic}"...`);

      try {
        const res = await fetch(`/api/topics/${encodeURIComponent(topic)}/bulk-upload`, {
          method: 'POST',
          body: formData
        });
        const data = await res.json();

        if (res.ok && data.success) {
          setExcelStatus(data.message || 'MCQs uploaded successfully!', 'success');
          alert(data.message || 'MCQs uploaded successfully!');
          excelFileInput.value = '';

          if (manageTopicSelect && manageTopicSelect.value === topic) {
            const activeChapterId = manageChapterSelect ? manageChapterSelect.value : 'all';
            loadQuestionsForTopic(topic, activeChapterId);
          }
        } else {
          setExcelStatus(data.message || 'Upload failed.', 'error');
          alert(data.message || 'Upload failed');
        }
      } catch (err) {
        console.error('Error uploading Excel MCQs:', err);
        setExcelStatus('Error uploading Excel file.', 'error');
        alert('Error uploading file.');
      } finally {
        excelUploadBtn.textContent = 'Upload Excel';
        syncExcelUploadState();
      }
    });
  }

  syncExcelUploadState();

  setTimeout(() => {
    if (typeof socket !== 'undefined') {
      socket.on('room_blocked', ({ message }) => {
        showRoomWarning(
          message || 'MCQ assessment is not available. Please create MCQ assessment before launching the QR.',
          document.getElementById('create-room-btn')
        );
      });

      socket.on('room_ready', ({ qrCode }) => {
        clearRoomWarning();
        const qrImg = document.getElementById('lobby-qr-img');
        const lobbyCard = document.getElementById('teacher-lobby-card');
        if (qrImg) qrImg.src = qrCode;
        if (lobbyCard) lobbyCard.classList.remove('hidden');
      });

      window.latestLeaderboard = [];

      socket.on('lobby_update', ({ players }) => {
        const countEl = document.getElementById('lobby-student-count');
        if (countEl) countEl.textContent = players.length;

        const list = document.getElementById('lobby-student-list');
        if (list) {
          list.innerHTML = '';
          const sortedPlayers = [...players].sort((a, b) => b.score - a.score);
          sortedPlayers.forEach((p, index) => {
            let rankIcon = `#${index + 1}`;
            if (index === 0) rankIcon = '🥇';
            if (index === 1) rankIcon = '🥈';
            if (index === 2) rankIcon = '🥉';

            list.innerHTML += `
              <li class="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-purple-500/10 border border-purple-500/20 text-purple-200">
                <div class="flex items-center gap-2">
                  <span class="font-bold text-sm">${rankIcon}</span>
                  <span class="font-semibold">#${index + 1} ${escapeHtml(p.name)}</span>
                </div>
                <span class="font-bold text-white">${escapeHtml(String(p.score))} pts</span>
              </li>
            `;
          });
        }
      });

      socket.on('teacher_leaderboard_update', (leaderboard) => {
        window.latestLeaderboard = leaderboard;
        const countEl = document.getElementById('lobby-student-count');
        if (countEl) countEl.textContent = leaderboard.length;

        const list = document.getElementById('lobby-student-list');
        if (list) {
          list.innerHTML = '';
          const sortedPlayers = [...leaderboard].sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return (a.totalTime || 0) - (b.totalTime || 0);
          });

          sortedPlayers.forEach((p, index) => {
            let rankIcon = `#${index + 1}`;
            if (index === 0) rankIcon = '🥇';
            if (index === 1) rankIcon = '🥈';
            if (index === 2) rankIcon = '🥉';

            list.innerHTML += `
              <li class="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-purple-500/10 border border-purple-500/20 text-purple-200 mb-1">
                <div class="flex items-center gap-2">
                  <span class="font-bold text-sm">${rankIcon}</span>
                  <span class="font-semibold text-white">${escapeHtml(p.name)}</span>
                </div>
                <div class="text-right">
                  <span class="font-bold text-emerald-400">${escapeHtml(String(p.score))} pts</span>
                  <span class="text-[11px] text-slate-400 block">(${escapeHtml(String(p.totalTime || 0))}s)</span>
                </div>
              </li>
            `;
          });
        }
      });

      socket.on('quiz_ended', () => {
        if (window.latestLeaderboard && window.latestLeaderboard.length > 0) {
          showTeacherPodiumModal(window.latestLeaderboard);
        }
      });
    }
  }, 500);

  const startQuizSessionBtn = document.getElementById('start-quiz-session-btn');
  if (startQuizSessionBtn) {
    startQuizSessionBtn.addEventListener('click', () => {
      if (window.currentRoomId && typeof socket !== 'undefined') {
        socket.emit('start_teacher_quiz', window.currentRoomId);

        const qrSection = document.getElementById('qr-code-section');
        if (qrSection) qrSection.classList.add('hidden');

        const startBtn = document.getElementById('start-quiz-session-btn');
        if (startBtn) startBtn.classList.add('hidden');
      }
    });
  }

  const questionForm = document.getElementById('questionForm');
  if (questionForm) {
    questionForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('edit-question-id').value;
      const { canEdit } = getTeacherPermissionFlags();

      if (id && !canEdit) {
        alert('You do not have Edit permission to update questions.');
        return;
      }

      const topicSelect = document.getElementById('modal-question-topic');
      const topic = topicSelect ? topicSelect.value : (manageTopicSelect?.value || 'default');
      const chapterSelect = document.getElementById('modal-question-chapter');
      const chapterId = chapterSelect ? chapterSelect.value : '';

      if (!id && !chapterId) {
        alert('Please select a chapter for this topic before adding an MCQ. Add a chapter first if none exists.');
        return;
      }

      const questionText = document.getElementById('modal-question-text').value;
      const options = [
        document.getElementById('modal-option-0').value,
        document.getElementById('modal-option-1').value,
        document.getElementById('modal-option-2').value,
        document.getElementById('modal-option-3').value
      ];
      const answer = parseInt(document.getElementById('modal-correct-answer').value, 10);

      const payload = { question: questionText, options, answer, category: topic, chapterId: chapterId || null };

      try {
        const url = id ? `/api/questions/${id}` : `/api/topics/${encodeURIComponent(topic)}/questions`;
        const method = id ? 'PUT' : 'POST';

        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();

        if (data.success) {
          closeQuestionModal();
          const activeChapterId = manageChapterSelect ? manageChapterSelect.value : 'all';
          loadQuestionsForTopic(topic, activeChapterId);
        } else {
          alert(data.message || 'Operation failed');
        }
      } catch (err) {
        alert('Error saving question');
      }
    });
  }

  loadChapters(chaptersTopicSelect ? chaptersTopicSelect.value : '');

  const modeSelect = document.getElementById('teacher-mode-select');
  const chapterContainer = document.getElementById('chapter-select-container');
  const topicSelect = document.getElementById('teacher-topic-select');

  if (modeSelect) {
    modeSelect.addEventListener('change', (e) => {
      clearRoomWarning();
      const isChapterMode = e.target.value.startsWith('chapter_');
      if (chapterContainer) {
        chapterContainer.classList.toggle('hidden', !isChapterMode);
      }
      if (isChapterMode && topicSelect) {
        updateChapterDropdownForSession(topicSelect.value);
      }
    });
  }

  if (topicSelect) {
    topicSelect.addEventListener('change', (e) => {
      clearRoomWarning();
      if (modeSelect && modeSelect.value.startsWith('chapter_')) {
        updateChapterDropdownForSession(e.target.value);
      }
    });
  }

  const openChapterBtn = document.getElementById('open-add-chapter-modal-btn');
  if (openChapterBtn) {
    openChapterBtn.onclick = () => {
      document.getElementById('edit-chapter-id').value = '';
      document.getElementById('chapterForm').reset();

      const titleEl = document.getElementById('chapter-modal-title');
      if (titleEl) titleEl.textContent = 'Add Chapter';

      const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
      const topics = currentUser.assignedTopics || ['default'];
      const preferredTopic = document.getElementById('chapters-manage-topic-select')?.value || topics[0];
      const modalTopicSelect = document.getElementById('modal-chapter-topic');
      if (modalTopicSelect) {
        modalTopicSelect.innerHTML = topics
          .map(t => `<option value="${escapeHtml(t)}" ${t === preferredTopic ? 'selected' : ''}>${escapeHtml(t)}</option>`)
          .join('');
      }

      document.getElementById('chapterModal').classList.remove('hidden');
    };
  }

  const chapterForm = document.getElementById('chapterForm');
  if (chapterForm) {
    chapterForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const chapterId = document.getElementById('edit-chapter-id').value;
      const { canEdit } = getTeacherPermissionFlags();

      if (chapterId && !canEdit) {
        alert('You do not have Edit permission to update chapters.');
        return;
      }

      const title = document.getElementById('modal-chapter-title').value;
      const topic = document.getElementById('modal-chapter-topic').value;
      const content = normalizeChapterText(document.getElementById('modal-chapter-content').value);

      const url = chapterId ? `/api/chapters/${chapterId}` : '/api/chapters';
      const method = chapterId ? 'PUT' : 'POST';

      try {
        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, topic, content })
        });
        const data = await res.json();

        if (data.success) {
          document.getElementById('chapterModal').classList.add('hidden');

          const mgrSelect = document.getElementById('chapters-manage-topic-select');
          if (mgrSelect) {
            mgrSelect.value = topic;
          }
          loadChapters(topic);

          if (manageTopicSelect && manageTopicSelect.value === topic) {
            const currentManageChapter = manageChapterSelect ? manageChapterSelect.value : 'all';
            populateManageChapterDropdown(topic, currentManageChapter);
          }

          const currentExcelTopic = document.getElementById('excel-topic-select')?.value;
          if (currentExcelTopic && currentExcelTopic === topic) {
            populateExcelChapterDropdown(topic);
          }

          if (topicSelect && topicSelect.value === topic && modeSelect && modeSelect.value.startsWith('chapter_')) {
            updateChapterDropdownForSession(topic);
          }
        } else {
          alert(data.message || 'Error saving chapter');
        }
      } catch (err) {
        alert('Failed to save chapter');
      }
    });
  }
});

async function loadQuestionsForTopic(topic, chapterId = 'all') {
  const tbody = document.getElementById('teacher-questions-table-body');
  if (!tbody) return;
  tbody.innerHTML = `<tr><td colspan="4" class="px-4 py-6 text-center text-xs text-slate-400">Loading questions...</td></tr>`;

  const { canEdit, canDelete } = getTeacherPermissionFlags();

  try {
    const chapterSelect = document.getElementById('teacher-manage-chapter-select');
    const activeChapterId = chapterId || (chapterSelect ? chapterSelect.value : 'all');
    const query = activeChapterId && activeChapterId !== 'all'
      ? `?chapterId=${encodeURIComponent(activeChapterId)}`
      : '';

    const res = await fetch(`/api/topics/${encodeURIComponent(topic)}/questions${query}`);
    const data = await res.json();

    if (data.success && data.questions.length > 0) {
      tbody.innerHTML = '';
      window.teacherQuestionsMap = {};

      data.questions.forEach((q, idx) => {
        const qKey = String(q._id || q.id || `q_${idx}`);
        window.teacherQuestionsMap[qKey] = q;

        const correctIdx = q.answer !== undefined ? q.answer : q.correctAnswer;
        const optionsHtml = q.options.map((opt, oIdx) =>
          `<span class="${oIdx === correctIdx ? 'text-emerald-400 font-bold' : 'text-slate-300'}">${oIdx + 1}. ${escapeHtml(opt)}</span>`
        ).join('<br>');

        const actionButtons = [];
        if (canEdit) {
          actionButtons.push(
            `<button type="button" onclick="editQuestionByKey('${escapeHtml(qKey)}')" class="px-2.5 py-1.5 rounded-lg bg-blue-500/10 text-blue-300 hover:bg-blue-500/20">Edit</button>`
          );
        }
        if (canDelete) {
          actionButtons.push(
            `<button type="button" onclick="deleteQuestion('${escapeHtml(q._id || q.id || '')}')" class="px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 hover:bg-rose-500/20">Delete</button>`
          );
        }
        const actionsHtml = actionButtons.length > 0
          ? actionButtons.join(' ')
          : `<span class="text-[11px] text-slate-500">View only</span>`;

        tbody.innerHTML += `
          <tr class="border-b border-white/5 hover:bg-white/5 transition-colors">
            <td class="px-4 py-3 text-xs text-slate-200 font-medium max-w-xs">${escapeHtml(q.question || q.questionText)}</td>
            <td class="px-4 py-3 text-xs">${optionsHtml}</td>
            <td class="px-4 py-3 text-xs text-emerald-300 font-semibold">Option ${escapeHtml(String(correctIdx + 1))}</td>
            <td class="px-4 py-3 text-xs text-right space-x-2">${actionsHtml}</td>
          </tr>
        `;
      });
      if (typeof window.renderProjectIcons === 'function') window.renderProjectIcons();
    } else {
      const emptyMsg = activeChapterId && activeChapterId !== 'all'
        ? 'No questions found for this topic and chapter. Click "Add Question" to create one.'
        : 'No questions found for this topic. Click "Add Question" to create one.';
      tbody.innerHTML = `<tr><td colspan="4" class="px-4 py-6 text-center text-xs text-slate-500">${emptyMsg}</td></tr>`;
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="px-4 py-6 text-center text-xs text-rose-400">Failed to load questions.</td></tr>`;
  }
}

window.editQuestionByKey = function(key) {
  const { canEdit } = getTeacherPermissionFlags();
  if (!canEdit) {
    alert('You do not have Edit permission for questions.');
    return;
  }
  const q = window.teacherQuestionsMap[key];
  if (q) openQuestionModal(q);
};

async function openQuestionModal(question = null) {
  const modal = document.getElementById('questionModal');
  const title = document.getElementById('question-modal-title');
  document.getElementById('edit-question-id').value = question ? (question._id || question.id) : '';

  const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
  const topics = currentUser.assignedTopics && currentUser.assignedTopics.length > 0 ? currentUser.assignedTopics : ['default'];
  const currentManageTopic = document.getElementById('teacher-manage-topic-select')?.value || topics[0];
  const currentManageChapter = document.getElementById('teacher-manage-chapter-select')?.value || '';

  const topicSelect = document.getElementById('modal-question-topic');
  if (topicSelect) {
    topicSelect.innerHTML = topics
      .map(t => `<option value="${escapeHtml(t)}" ${t === (question?.category || currentManageTopic) ? 'selected' : ''}>${escapeHtml(t)}</option>`)
      .join('');
  }

  const preferredChapter = question?.chapterId || (currentManageChapter !== 'all' ? currentManageChapter : '');
  await updateChapterDropdownForModal(topicSelect?.value, preferredChapter);

  if (topicSelect) {
    topicSelect.onchange = (e) => updateChapterDropdownForModal(e.target.value);
  }

  document.getElementById('modal-question-text').value = question ? (question.question || question.questionText) : '';
  for (let i = 0; i < 4; i++) {
    document.getElementById(`modal-option-${i}`).value = question && question.options ? question.options[i] : '';
  }
  document.getElementById('modal-correct-answer').value = question ? (question.answer !== undefined ? question.answer : question.correctAnswer) : '0';

  title.textContent = question ? 'Edit Question' : 'Add New Question';
  modal.classList.remove('hidden');
}

async function updateChapterDropdownForModal(topic, selectedChapterId = '') {
  const chapterSelect = document.getElementById('modal-question-chapter');
  const submitBtn = document.querySelector('#questionForm button[type="submit"]');
  if (!chapterSelect) return;

  chapterSelect.innerHTML = `<option value="">Loading chapters...</option>`;
  if (submitBtn) submitBtn.disabled = true;

  try {
    const res = await fetch(`/api/chapters?topic=${encodeURIComponent(topic)}`);
    const data = await res.json();
    const chapters = data.success
      ? data.chapters.filter(c => c.topic === topic)
      : [];

    if (chapters.length === 0) {
      chapterSelect.innerHTML = `<option value="">No chapters found — add a chapter first</option>`;
      if (submitBtn) submitBtn.disabled = true;
      alert('Please add at least one chapter for this topic before uploading/adding MCQs.');
      return;
    }

    chapterSelect.innerHTML = `<option value="">-- Select Chapter --</option>` +
      chapters.map(c => `<option value="${escapeHtml(c.chapterId)}" ${c.chapterId === selectedChapterId ? 'selected' : ''}>${escapeHtml(c.title)}</option>`).join('');

    if (submitBtn) submitBtn.disabled = false;
  } catch (err) {
    console.error('Failed to load chapters for question modal:', err);
    chapterSelect.innerHTML = `<option value="">Error loading chapters</option>`;
  }
}

function closeQuestionModal() {
  document.getElementById('questionModal').classList.add('hidden');
}

window.editQuestion = function(q) {
  const { canEdit } = getTeacherPermissionFlags();
  if (!canEdit) {
    alert('You do not have Edit permission for questions.');
    return;
  }
  openQuestionModal(q);
};

window.deleteQuestion = async function(id) {
  const { canDelete } = getTeacherPermissionFlags();
  if (!canDelete) {
    alert('You do not have Delete permission for questions.');
    return;
  }
  if (!confirm('Are you sure you want to delete this question?')) return;
  try {
    const res = await fetch(`/api/questions/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      const manageTopicSelect = document.getElementById('teacher-manage-topic-select');
      const manageChapterSelect = document.getElementById('teacher-manage-chapter-select');
      const topic = manageTopicSelect ? manageTopicSelect.value : 'default';
      const chapterId = manageChapterSelect ? manageChapterSelect.value : 'all';
      loadQuestionsForTopic(topic, chapterId);
    } else {
      alert(data.message || 'Failed to delete');
    }
  } catch (err) {
    alert('Error deleting question');
  }
};

function showTeacherPodiumModal(leaderboard) {
  const sorted = [...leaderboard].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.totalTime || 0) - (b.totalTime || 0);
  });

  const top1 = sorted[0] || { name: 'N/A', score: 0, totalTime: 0 };
  const top2 = sorted[1] || { name: 'N/A', score: 0, totalTime: 0 };
  const top3 = sorted[2] || { name: 'N/A', score: 0, totalTime: 0 };

  const existingModal = document.getElementById('podium-celebration-modal');
  if (existingModal) existingModal.remove();

  const modalHtml = `
    <div id="podium-celebration-modal" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-4 animate-fade-in">
      <div class="podium-fireworks-card bg-slate-900 border border-purple-500/40 p-8 rounded-3xl w-full max-w-lg shadow-2xl text-center relative overflow-hidden space-y-6">

        <img src="../../images/celebration.gif" alt="" aria-hidden="true" class="podium-fireworks-bg" />
        <div class="podium-fireworks-overlay"></div>

        <div class="absolute -top-24 -left-24 w-48 h-48 bg-purple-600/20 rounded-full blur-3xl pointer-events-none"></div>

        <div>
          <h2 class="text-2xl font-bold text-white tracking-tight">🏆 Quiz Winners Podium 🏆</h2>
          <p class="text-xs text-slate-400 mt-1">Ranked by highest score, with total time as tie-breaker</p>
        </div>

        <div class="grid grid-cols-3 gap-3 items-end pt-2">

          <!-- 2nd Place -->
          <div class="p-4 rounded-2xl bg-slate-800/60 border border-slate-700 flex flex-col items-center justify-center space-y-1 shadow-md transform -translate-y-2">
            <span class="text-3xl animate-bounce"><img src="../images/rank-2.png" alt="2nd Place" class="w-16 h-16 object-contain mb-1 animate-bounce" /></span>
            <div class="text-[11px] font-semibold text-slate-300 truncate w-full" title="${escapeHtml(top2.name)}">${escapeHtml(top2.name)}</div>
            <div class="text-xs font-bold text-slate-200">${escapeHtml(String(top2.score))} pts</div>
            <div class="text-[10px] text-slate-400">(${escapeHtml(String(top2.totalTime || 0))}s)</div>
            <div class="text-[9px] uppercase tracking-wider text-slate-400 font-bold mt-1">2nd Place</div>
          </div>

          <!-- 1st Place -->
          <div class="p-5 rounded-2xl bg-gradient-to-b from-amber-500/20 to-purple-600/20 border border-amber-500/40 flex flex-col items-center justify-center space-y-1.5 shadow-xl transform -translate-y-4">
            <span class="text-3xl animate-bounce"><img src="../images/rank-1.png" alt="1st Place" class="w-16 h-16 object-contain mb-1 animate-bounce" /></span>
            <div class="text-xs font-bold text-white truncate w-full" title="${escapeHtml(top1.name)}">${escapeHtml(top1.name)}</div>
            <div class="text-sm font-extrabold text-amber-300">${escapeHtml(String(top1.score))} pts</div>
            <div class="text-[11px] text-amber-200/80">(${escapeHtml(String(top1.totalTime || 0))}s)</div>
            <div class="text-[10px] uppercase tracking-wider text-amber-400 font-bold mt-1">1st Place</div>
          </div>

          <!-- 3rd Place -->
          <div class="p-4 rounded-2xl bg-slate-800/60 border border-slate-700 flex flex-col items-center justify-center space-y-1 shadow-md">
            <span class="text-3xl animate-bounce"><img src="../images/rank-3.png" alt="3rd Place" class="w-16 h-16 object-contain mb-1 animate-bounce" /></span>
            <div class="text-[11px] font-semibold text-slate-300 truncate w-full" title="${escapeHtml(top3.name)}">${escapeHtml(top3.name)}</div>
            <div class="text-xs font-bold text-slate-200">${escapeHtml(String(top3.score))} pts</div>
            <div class="text-[10px] text-slate-400">(${escapeHtml(String(top3.totalTime || 0))}s)</div>
            <div class="text-[9px] uppercase tracking-wider text-amber-600 font-bold mt-1">3rd Place</div>
          </div>

        </div>

        <button type="button" onclick="document.getElementById('podium-celebration-modal').remove()" class="w-full py-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold shadow-lg shadow-purple-600/30 transition-all">
          Close Podium & View Full Leaderboard
        </button>

      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', modalHtml);
}

// --- Chapter Management Logic ---

window.closeChapterViewModal = function() {
  const modal = document.getElementById('chapterViewModal');
  if (modal) modal.classList.add('hidden');
};

window.viewChapterByKey = function(key) {
  const chapter = window.teacherChaptersMap[key];
  if (!chapter) return;

  const topicEl = document.getElementById('view-chapter-topic');
  const titleEl = document.getElementById('view-chapter-title');
  const contentEl = document.getElementById('view-chapter-content');
  const modal = document.getElementById('chapterViewModal');

  if (topicEl) topicEl.textContent = chapter.topic || '';
  if (titleEl) titleEl.textContent = chapter.title || chapter.chapterId || 'Chapter';
  if (contentEl) contentEl.textContent = normalizeChapterText(chapter.content) || 'No content available.';
  if (modal) modal.classList.remove('hidden');
};

async function loadChapters(selectedTopic = '') {
  const tbody = document.getElementById('chapters-table-body');
  const countEl = document.getElementById('chapters-manager-count');
  const topicSelect = document.getElementById('chapters-manage-topic-select');
  if (!tbody) return;

  const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
  const allowedTopics = currentUser.assignedTopics && currentUser.assignedTopics.length > 0
    ? currentUser.assignedTopics
    : ['default'];

  const activeTopic = selectedTopic || (topicSelect ? topicSelect.value : '');
  if (!activeTopic) {
    if (countEl) countEl.textContent = '0 chapters';
    tbody.innerHTML = `<tr><td colspan="3" class="px-4 py-6 text-center text-xs text-slate-500">Select a topic above to view its chapters.</td></tr>`;
    return;
  }

  if (!allowedTopics.includes(activeTopic)) {
    if (countEl) countEl.textContent = '0 chapters';
    tbody.innerHTML = `<tr><td colspan="3" class="px-4 py-6 text-center text-xs text-rose-400">You do not have access to this topic.</td></tr>`;
    return;
  }

  const { canEdit, canDelete } = getTeacherPermissionFlags(currentUser);
  tbody.innerHTML = `<tr><td colspan="3" class="px-4 py-6 text-center text-xs text-slate-400">Loading chapters...</td></tr>`;

  try {
    const res = await fetch(`/api/chapters?topic=${encodeURIComponent(activeTopic)}`);
    const data = await res.json();

    const matchingChapters = (data.success && Array.isArray(data.chapters))
      ? data.chapters.filter(c => c.topic === activeTopic)
      : [];

    if (countEl) {
      countEl.textContent = `${matchingChapters.length} ${matchingChapters.length === 1 ? 'chapter' : 'chapters'}`;
    }

    window.teacherChaptersMap = {};

    if (matchingChapters.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" class="px-4 py-6 text-center text-xs text-slate-500">No chapters found for "${escapeHtml(activeTopic)}".</td></tr>`;
      return;
    }

    tbody.innerHTML = '';
    matchingChapters.forEach((c, idx) => {
      const key = String(c.chapterId || c._id || `ch_${idx}`);
      window.teacherChaptersMap[key] = c;

      const cleanContent = normalizeChapterText(c.content).replace(/\s+/g, ' ').trim();
      const actionButtons = [
        `<button type="button" onclick="viewChapterByKey('${escapeHtml(key)}')" class="px-2.5 py-1.5 rounded-lg bg-purple-500/15 text-purple-200 hover:bg-purple-500/25">View</button>`
      ];

      if (canEdit) {
        actionButtons.push(
          `<button type="button" onclick="editChapterByKey('${escapeHtml(key)}')" class="px-2.5 py-1.5 rounded-lg bg-blue-500/10 text-blue-300 hover:bg-blue-500/20">Edit</button>`
        );
      }
      if (canDelete) {
        actionButtons.push(
          `<button type="button" onclick="deleteChapter('${escapeHtml(c.chapterId || c._id || '')}')" class="px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 hover:bg-rose-500/20">Delete</button>`
        );
      }

      tbody.innerHTML += `
        <tr class="border-b border-white/5 hover:bg-white/5 transition-colors">
          <td class="px-4 py-3 text-xs text-slate-200 font-medium">${escapeHtml(c.title)}</td>
          <td class="px-4 py-3 text-xs text-slate-400 truncate max-w-md">${escapeHtml(cleanContent)}</td>
          <td class="px-4 py-3 text-xs text-right space-x-2 whitespace-nowrap">${actionButtons.join(' ')}</td>
        </tr>
      `;
    });

    if (typeof window.renderProjectIcons === 'function') window.renderProjectIcons();
  } catch (err) {
    console.error('Failed to load chapters:', err);
    tbody.innerHTML = `<tr><td colspan="3" class="px-4 py-6 text-center text-xs text-rose-400">Failed to load chapters.</td></tr>`;
  }
}

async function updateChapterDropdownForSession(topic) {
  const chapterSelect = document.getElementById('teacher-chapter-select');
  if (!chapterSelect) return;

  chapterSelect.innerHTML = `<option value="">Loading chapters...</option>`;
  chapterSelect.value = '';

  try {
    const res = await fetch(`/api/chapters?topic=${encodeURIComponent(topic)}`);
    const data = await res.json();
    const matchingChapters = data.success
      ? data.chapters.filter(c => c.topic === topic)
      : [];

    if (matchingChapters.length > 0) {
      chapterSelect.innerHTML = matchingChapters
        .map(c => `<option value="${escapeHtml(c.chapterId)}">${escapeHtml(c.title)}</option>`)
        .join('');
    } else {
      chapterSelect.innerHTML = `<option value="">No chapters available for this topic</option>`;
      chapterSelect.value = '';
    }
  } catch (err) {
    console.error('Error fetching chapters for room setup:', err);
    chapterSelect.innerHTML = `<option value="">Error loading chapters</option>`;
    chapterSelect.value = '';
  }
}

window.editChapterByKey = function(key) {
  const { canEdit } = getTeacherPermissionFlags();
  if (!canEdit) {
    alert('You do not have Edit permission for chapters.');
    return;
  }
  const chapter = window.teacherChaptersMap[key];
  if (chapter) {
    window.editChapter(chapter);
  }
};

window.editChapter = function(chapter) {
  const { canEdit } = getTeacherPermissionFlags();
  if (!canEdit) {
    alert('You do not have Edit permission for chapters.');
    return;
  }

  document.getElementById('edit-chapter-id').value = chapter.chapterId || chapter._id || '';
  document.getElementById('modal-chapter-title').value = chapter.title || '';
  document.getElementById('modal-chapter-content').value = normalizeChapterText(chapter.content);

  const currentUser = JSON.parse(localStorage.getItem('currentUser') || '{}');
  const topics = currentUser.assignedTopics && currentUser.assignedTopics.length > 0 ? currentUser.assignedTopics : ['default'];

  const modalTopicSelect = document.getElementById('modal-chapter-topic');
  if (modalTopicSelect) {
    modalTopicSelect.innerHTML = topics.map(t => `<option value="${escapeHtml(t)}" ${t === chapter.topic ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('');
  }

  const titleEl = document.getElementById('chapter-modal-title');
  if (titleEl) titleEl.textContent = 'Edit Chapter';

  document.getElementById('chapterModal').classList.remove('hidden');
};

window.deleteChapter = async function(chapterId) {
  const { canDelete } = getTeacherPermissionFlags();
  if (!canDelete) {
    alert('You do not have Delete permission for chapters.');
    return;
  }
  if (!confirm('Are you sure you want to delete this chapter?')) return;
  try {
    const res = await fetch(`/api/chapters/${chapterId}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      const currentTopic = document.getElementById('chapters-manage-topic-select')?.value || '';
      loadChapters(currentTopic);
    } else {
      alert(data.message || 'Failed to delete chapter');
    }
  } catch (err) {
    alert('Error deleting chapter');
  }
};
