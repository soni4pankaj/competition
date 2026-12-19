// --- Participant Chapter Progress & Weak-Point Report UI ---

document.addEventListener('DOMContentLoaded', () => {
  const reportPanel = document.getElementById('participant-progress-report-panel');
  if (!reportPanel) return;

  const participantSelect = document.getElementById('report-participant-select');
  const selectAllParticipantsBtn = document.getElementById('report-select-all-participants-btn');
  const chapterSelect = document.getElementById('report-chapter-select');
  const generateBtn = document.getElementById('report-generate-btn');
  const exportCsvBtn = document.getElementById('report-export-csv-btn');
  const exportPdfBtn = document.getElementById('report-export-pdf-btn');
  const resultsContainer = document.getElementById('report-cards-container');
  const statusEl = document.getElementById('report-status-msg');

  // Ensure select and options remain high-contrast regardless of global project.css rules
  function styleSelectControls() {
    [participantSelect, chapterSelect].forEach(sel => {
      if (!sel) return;
      sel.style.backgroundColor = '#0f172a';
      sel.style.color = '#f8fafc';
      sel.style.borderColor = 'rgba(255, 255, 255, 0.18)';
      Array.from(sel.options).forEach(opt => {
        opt.style.backgroundColor = '#0f172a';
        opt.style.color = '#f8fafc';
        opt.style.padding = '6px 8px';
      });
    });
  }

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getSelectedParticipants() {
    if (!participantSelect) return [];
    return Array.from(participantSelect.selectedOptions)
      .map(o => o.value)
      .filter(Boolean);
  }

  function getSelectedParticipantsParam() {
    const selected = getSelectedParticipants();
    if (selected.length === 0 || selected.includes('__ALL__')) {
      return 'all';
    }
    return selected.join(',');
  }

  function getSelectedChapterParam() {
    if (!chapterSelect || !chapterSelect.value) return 'all';
    return chapterSelect.value;
  }

  function buildReportUrl(format = 'json') {
    const params = new URLSearchParams({
      participants: getSelectedParticipantsParam(),
      chapterId: getSelectedChapterParam(),
      format
    });
    return `/api/reports/participant-chapter-progress?${params.toString()}`;
  }

  function clearProgressCards(message = '') {
    if (resultsContainer) resultsContainer.innerHTML = '';
    if (message && statusEl) statusEl.textContent = message;
  }

  async function populateFilterOptions() {
    if (statusEl) statusEl.textContent = 'Loading participants and chapters...';

    try {
      const [reportRes, chaptersRes] = await Promise.all([
        fetch('/api/reports/participant-chapter-progress?participants=all&chapterId=all'),
        fetch('/api/chapters').catch(() => null)
      ]);

      const reportData = reportRes.ok ? await reportRes.json() : { success: false, reports: [] };
      const chaptersData = chaptersRes && chaptersRes.ok ? await chaptersRes.json() : null;

      const previouslySelected = participantSelect
        ? Array.from(participantSelect.selectedOptions).map(o => o.value)
        : [];
      const previousChapter = chapterSelect ? chapterSelect.value : 'all';

      const reports = Array.isArray(reportData.reports) ? reportData.reports : [];

      if (participantSelect) {
        if (reports.length === 0) {
          participantSelect.innerHTML = `<option value="__ALL__">All Participants (None registered yet)</option>`;
        } else {
          const opts = [`<option value="__ALL__">All Participants (${reports.length})</option>`];
          for (const r of reports) {
            const label = r.email
              ? `${r.name} (#${r.pin}) — ${r.email}`
              : `${r.name} (#${r.pin})`;
            opts.push(`<option value="${esc(r.key)}">${esc(label)}</option>`);
          }
          participantSelect.innerHTML = opts.join('');

          // Preserve only previously valid selections; do not auto-select by default
          if (previouslySelected.length > 0) {
            Array.from(participantSelect.options).forEach(opt => {
              opt.selected = previouslySelected.includes(opt.value);
            });
          } else {
            Array.from(participantSelect.options).forEach(opt => {
              opt.selected = false;
            });
          }
        }
      }

      if (chapterSelect) {
        const chapMap = new Map();

        // 1. Add chapters from /api/chapters if available
        const rawChapters = Array.isArray(chaptersData)
          ? chaptersData
          : (Array.isArray(chaptersData && chaptersData.chapters) ? chaptersData.chapters : []);
        for (const ch of rawChapters) {
          const cId = String(ch.chapterId || ch._id || '').trim();
          if (cId) {
            chapMap.set(cId, ch.title || ch.name || cId);
          }
        }

        // 2. Also include any chapterId seen in participant attempt history
        for (const r of reports) {
          for (const ch of (r.chapters || [])) {
            if (ch.chapterId && !chapMap.has(ch.chapterId)) {
              chapMap.set(ch.chapterId, ch.chapterTitle || ch.chapterId);
            }
          }
        }

        const chapOptions = ['<option value="all">All Chapters</option>'];
        for (const [cId, cTitle] of chapMap.entries()) {
          chapOptions.push(`<option value="${esc(cId)}">${esc(cTitle)}</option>`);
        }
        chapterSelect.innerHTML = chapOptions.join('');

        if (previousChapter && Array.from(chapterSelect.options).some(o => o.value === previousChapter)) {
          chapterSelect.value = previousChapter;
        } else {
          chapterSelect.value = 'all';
        }
      }

      styleSelectControls();

      if (statusEl) {
        statusEl.textContent = reports.length > 0
          ? `Loaded ${reports.length} participant(s). Select participant(s) (or Reset to All) and click Generate Cards.`
          : 'No participants found in database yet.';
      }
    } catch (err) {
      console.error('Failed to populate report filters:', err);
      if (statusEl) statusEl.textContent = 'Could not load participants list.';
    }
  }

  function renderProgressCards(reports) {
    if (!resultsContainer) return;
    if (!Array.isArray(reports) || reports.length === 0) {
      resultsContainer.innerHTML = `<p class="text-xs text-slate-400">No participant progress cards found for the selected filters.</p>`;
      return;
    }

    resultsContainer.innerHTML = reports.map(card => {
      const weakTags = card.weakChapters.length > 0
        ? card.weakChapters.map(w =>
            `<span class="px-2 py-0.5 rounded-full text-[11px] bg-rose-500/20 text-rose-300 border border-rose-500/30">${esc(w.chapterTitle)} (${esc(w.accuracyPct)}%)</span>`
          ).join(' ')
        : `<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">No Weak Chapters</span>`;

      const chapterRows = card.chapters.length > 0
        ? card.chapters.map(ch => `
            <div class="p-3 rounded-xl bg-slate-950/60 border ${ch.isWeak ? 'border-rose-500/40' : 'border-white/10'} flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div>
                <div class="font-semibold text-slate-100">${esc(ch.chapterTitle)} <span class="text-slate-400 font-normal">(${esc(ch.category)})</span></div>
                <div class="text-slate-400 mt-0.5">
                  Attempts: <strong class="text-slate-200">${ch.attemptsCount}</strong> |
                  Correct: <strong class="text-emerald-300">${ch.correctCount}</strong> (+${ch.correctCount * 4}) |
                  Wrong: <strong class="text-rose-300">${ch.wrongCount}</strong> (-${ch.wrongCount * 1}) |
                  Unanswered: <strong class="text-slate-200">${ch.unansweredCount}</strong>
                </div>
                <div class="text-[11px] mt-1 ${ch.isWeak ? 'text-rose-300' : 'text-emerald-300'}">
                  ${ch.isWeak ? `⚠️ Weak Point: ${esc(ch.weakReason)}` : '✓ Strong Chapter'}
                </div>
              </div>
              <div class="sm:text-right shrink-0">
                <div class="font-bold text-sm text-white">${ch.totalScore} / ${ch.maxPossibleScore} pts</div>
                <div class="text-[11px] text-slate-300">Accuracy: <strong>${ch.accuracyPct}%</strong></div>
              </div>
            </div>
          `).join('')
        : `<div class="text-xs text-slate-400 p-3 rounded-xl bg-slate-950/40">No chapter attempts recorded yet for this participant.</div>`;

      return `
        <div class="p-5 rounded-2xl bg-slate-900/60 border border-white/15 space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div>
              <h3 class="text-base font-bold text-white">${esc(card.name)} <span class="text-xs font-normal text-purple-300">(#${esc(card.pin)})</span></h3>
              <div class="text-[11px] text-slate-400">${esc(card.email || 'Email not provided')} • ${card.attemptsCount} attempt(s)</div>
            </div>
            <div class="sm:text-right">
              <div class="text-sm font-bold text-amber-300">NEET Score: ${card.overallScore} / ${card.overallMaxScore}</div>
              <div class="text-xs text-slate-300">Overall Accuracy: <strong>${card.overallAccuracyPct}%</strong></div>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-semibold text-slate-300 mr-1">Weak Points:</span>
            ${weakTags}
          </div>

          <div class="space-y-2">
            ${chapterRows}
          </div>
        </div>
      `;
    }).join('');
  }

  async function runReport() {
    const selected = getSelectedParticipants();
    if (selected.length === 0) {
      clearProgressCards('Please select at least one participant (or click "Reset to All"), then click Generate Cards.');
      return;
    }

    if (statusEl) statusEl.textContent = 'Generating participant chapter progress cards...';
    try {
      const res = await fetch(buildReportUrl('json'));
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (statusEl) statusEl.textContent = data.message || 'Could not generate report.';
        return;
      }
      if (statusEl) {
        statusEl.textContent = `Showing progress cards for ${data.totalParticipants} participant(s).`;
      }
      renderProgressCards(data.reports || []);
    } catch (err) {
      console.error('Error generating progress report:', err);
      if (statusEl) statusEl.textContent = 'Server error while generating report.';
    }
  }

  if (selectAllParticipantsBtn && participantSelect) {
    selectAllParticipantsBtn.addEventListener('click', () => {
      Array.from(participantSelect.options).forEach(opt => {
        opt.selected = opt.value === '__ALL__';
      });
      clearProgressCards('All Participants selected. Click Generate Cards to display progress cards.');
    });
  }

  if (generateBtn) generateBtn.addEventListener('click', runReport);
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      window.location.href = buildReportUrl('csv');
    });
  }
  if (exportPdfBtn) {
    exportPdfBtn.addEventListener('click', () => {
      window.open(buildReportUrl('pdf'), '_blank', 'noopener,noreferrer');
    });
  }

  window.refreshProgressReportFilters = async function () {
    await populateFilterOptions();
    clearProgressCards('Filters refreshed. Select participant(s) and click Generate Cards.');
  };

  // Populate filters only; do not render cards by default
  clearProgressCards('');
  populateFilterOptions();
});
