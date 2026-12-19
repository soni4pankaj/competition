(function () {
  const topicSelect = document.getElementById('topic-report-topic-select');
  const checklist = document.getElementById('topic-report-chapter-checklist');
  const toggleAllBtn = document.getElementById('topic-report-toggle-all-btn');
  const generateBtn = document.getElementById('topic-report-generate-btn');
  const statusEl = document.getElementById('topic-report-status');

  const includeContentEl = document.getElementById('topic-report-include-content');
  const includeMcqsEl = document.getElementById('topic-report-include-mcqs');
  const includeAnswersEl = document.getElementById('topic-report-include-answers');

  if (!topicSelect || !checklist || !generateBtn) return;

  function setStatus(msg, tone = 'muted') {
    statusEl.textContent = msg || '';
    statusEl.className = 'text-xs ' + (
      tone === 'error' ? 'text-rose-400 font-medium' :
      tone === 'success' ? 'text-emerald-400 font-medium' :
      'text-slate-400'
    );
  }

  function getSelectedChapterIds() {
    return Array.from(checklist.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value);
  }

  function syncButton() {
    generateBtn.disabled = !(topicSelect.value && getSelectedChapterIds().length > 0);
  }

  async function loadChaptersForTopic(topic) {
    checklist.innerHTML = '';
    syncButton();

    if (!topic) {
      checklist.innerHTML = '<p class="text-slate-500">Select a topic to load chapters.</p>';
      return;
    }

    checklist.innerHTML = '<p class="text-slate-400">Loading chapters...</p>';
    setStatus('');

    try {
      const res = await fetch(`/api/chapters?topic=${encodeURIComponent(topic)}`);
      const data = await res.json();
      const chapters = data.success && Array.isArray(data.chapters)
        ? data.chapters.filter((c) => c.topic === topic)
        : [];

      if (!chapters.length) {
        checklist.innerHTML = '<p class="text-slate-500">No chapters found for this topic.</p>';
        return;
      }

      checklist.innerHTML = '';
      chapters.forEach((ch, idx) => {
        const id = String(ch.chapterId || ch._id);
        const label = document.createElement('label');
        label.className = 'flex items-center gap-2 py-1 px-2 rounded-lg hover:bg-white/5 cursor-pointer';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = id;
        cb.addEventListener('change', syncButton);

        const span = document.createElement('span');
        span.textContent = `${idx + 1}. ${ch.title}`;

        label.append(cb, span);
        checklist.appendChild(label);
      });

      if (toggleAllBtn) toggleAllBtn.textContent = 'Select All';
    } catch (err) {
      console.error('Failed to load chapters for report:', err);
      checklist.innerHTML = '<p class="text-rose-400">Error loading chapters.</p>';
    }
  }

  window.syncReportTopics = function (topics) {
    const prev = topicSelect.value;
    const list = Array.isArray(topics) && topics.length ? topics : ['default'];
    topicSelect.innerHTML = '<option value="">-- Select Topic --</option>' +
      list.map((t) => `<option value="${String(t).replace(/"/g, '&quot;')}">${t}</option>`).join('');

    if (prev && list.includes(prev)) {
      topicSelect.value = prev;
    } else {
      checklist.innerHTML = '<p class="text-slate-500">Select a topic to load chapters.</p>';
      syncButton();
    }
  };

  topicSelect.addEventListener('change', () => loadChaptersForTopic(topicSelect.value));

  toggleAllBtn?.addEventListener('click', () => {
    const boxes = Array.from(checklist.querySelectorAll('input[type="checkbox"]'));
    if (!boxes.length) return;
    const allChecked = boxes.every((b) => b.checked);
    boxes.forEach((b) => { b.checked = !allChecked; });
    toggleAllBtn.textContent = allChecked ? 'Select All' : 'Clear All';
    syncButton();
  });

  generateBtn.addEventListener('click', async () => {
    const topic = topicSelect.value;
    const chapterIds = getSelectedChapterIds();
    if (!topic || !chapterIds.length) return;

    generateBtn.disabled = true;
    const prevText = generateBtn.textContent;
    generateBtn.textContent = 'Generating...';
    setStatus('Building PDF report...');

    try {
      const res = await fetch('/api/reports/topic-chapters-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic,
          chapterIds,
          includeContent: Boolean(includeContentEl?.checked),
          includeMcqs: Boolean(includeMcqsEl?.checked),
          includeAnswers: Boolean(includeAnswersEl?.checked),
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || 'PDF generation failed');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${topic.replace(/[^a-z0-9_-]/gi, '_')}_Report.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus('PDF downloaded.', 'success');
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Could not generate PDF.', 'error');
    } finally {
      generateBtn.textContent = prevText;
      syncButton();
    }
  });
})();
