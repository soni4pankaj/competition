// --- Topic Master Management Script ---

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function loadTopicsMaster() {
  try {
    const res = await fetch('/api/admin/topics');
    const data = await res.json();

    if (data.success) {
      const checkboxContainer = document.getElementById('user-topics-checkboxes');
      const editCheckboxContainer = document.getElementById('edit-user-topics-checkboxes');
      const tagsContainer = document.getElementById('topic-tags-container');

      if (checkboxContainer) checkboxContainer.innerHTML = '';
      if (editCheckboxContainer) editCheckboxContainer.innerHTML = '';
      if (tagsContainer) tagsContainer.innerHTML = '';

      if (!data.topics || data.topics.length === 0) {
        if (tagsContainer) {
          tagsContainer.innerHTML = '<span class="text-xs text-slate-500">No topics found. Add one above!</span>';
        }
        if (checkboxContainer) {
          checkboxContainer.innerHTML = '<span class="text-xs text-slate-500">No topics found. Add one above!</span>';
        }
        if (editCheckboxContainer) {
          editCheckboxContainer.innerHTML = '<span class="text-xs text-slate-500">No topics found.</span>';
        }
        return;
      }

      data.topics.forEach(t => {
        const safeName = escapeHtml(t.name);
        const safeId = escapeHtml(t._id);

        // Render topic badge with Edit & Delete controls in Admin Dashboard
        if (tagsContainer) {
          tagsContainer.innerHTML += `
            <div class="topic-chip w-full flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl bg-purple-500/15 border border-purple-500/30 text-purple-200 font-medium" data-id="${safeId}" data-name="${safeName}">
              <span class="topic-name-label truncate">${safeName}</span>
              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  class="edit-topic-btn p-1 rounded-lg text-amber-300 hover:text-amber-200 hover:bg-amber-500/20 transition-colors"
                  data-id="${safeId}"
                  data-name="${safeName}"
                  title="Edit topic"
                  aria-label="Edit ${safeName}"
                >
                  <span data-icon="pencil" class="w-3.5 h-3.5"></span>
                </button>
                <button
                  type="button"
                  class="delete-topic-btn p-1 rounded-lg text-rose-300 hover:text-rose-200 hover:bg-rose-500/20 transition-colors"
                  data-id="${safeId}"
                  data-name="${safeName}"
                  title="Delete topic"
                  aria-label="Delete ${safeName}"
                >
                  <span data-icon="trash-2" class="w-3.5 h-3.5"></span>
                </button>
              </div>
            </div>
          `;
        }
        // Render checkboxes for Create User Form
        if (checkboxContainer) {
          checkboxContainer.innerHTML += `
            <label class="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input type="checkbox" name="selectedTopics" value="${safeName}" class="topic-checkbox accent-purple-500 rounded">
              <span>${safeName}</span>
            </label>
          `;
        }

        // Render checkboxes for Edit User Modal
        if (editCheckboxContainer) {
          editCheckboxContainer.innerHTML += `
            <label class="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input type="checkbox" name="editSelectedTopics" value="${safeName}" class="edit-topic-checkbox accent-purple-500 rounded">
              <span>${safeName}</span>
            </label>
          `;
        }
      });

		if (typeof window.renderProjectIcons === 'function') {
		  window.renderProjectIcons();
		}

    }
  } catch (err) {
    console.error('Failed to load topic list:', err);
  }
}

function enterTopicEditMode(chipEl, topicId, currentName) {
  if (!chipEl) return;

  chipEl.dataset.editing = 'true';
  chipEl.innerHTML = `
    <input
      type="text"
      class="edit-topic-input flex-1 min-w-0 px-2.5 py-1 rounded-lg bg-slate-950/80 border border-purple-400/50 text-xs text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
      value="${escapeHtml(currentName)}"
    />
    <div class="flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        class="save-topic-btn px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold transition-colors"
        data-id="${escapeHtml(topicId)}"
      >
        Save
      </button>
      <button
        type="button"
        class="cancel-topic-edit-btn px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold transition-colors"
      >
        Cancel
      </button>
    </div>
  `;

  const input = chipEl.querySelector('.edit-topic-input');
  if (input) {
    input.focus();
    input.select();
  }
}

async function saveTopicEdit(chipEl, topicId) {
  const input = chipEl.querySelector('.edit-topic-input');
  const newName = input ? input.value.trim() : '';

  if (!newName) {
    alert('Topic name cannot be empty.');
    if (input) input.focus();
    return;
  }

  try {
    const res = await fetch(`/api/admin/topics/${encodeURIComponent(topicId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName })
    });
    const data = await res.json();

    if (data.success) {
      await loadTopicsMaster();
    } else {
      alert(data.message || 'Failed to update topic.');
    }
  } catch (err) {
    alert('Error updating topic.');
  }
}

async function deleteTopicById(topicId, topicName) {
  const confirmed = confirm(`Are you sure you want to delete the topic "${topicName}"?`);
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/admin/topics/${encodeURIComponent(topicId)}`, {
      method: 'DELETE'
    });
    const data = await res.json();

    if (data.success) {
      await loadTopicsMaster();
    } else {
      alert(data.message || 'Failed to delete topic.');
    }
  } catch (err) {
    alert('Error deleting topic.');
  }
}

// Handle adding new topic & delegating Edit / Delete actions
document.addEventListener('DOMContentLoaded', () => {
  const createTopicForm = document.getElementById('createTopicForm');
  if (createTopicForm) {
    createTopicForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nameInput = document.getElementById('new-topic-name');
      const name = nameInput.value.trim();

      if (!name) return;

      try {
        const res = await fetch('/api/admin/topics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name })
        });
        const data = await res.json();

        if (data.success) {
          nameInput.value = '';
          loadTopicsMaster();
        } else {
          alert(data.message);
        }
      } catch (err) {
        alert('Error adding topic');
      }
    });
  }

  const tagsContainer = document.getElementById('topic-tags-container');
  if (tagsContainer) {
    tagsContainer.addEventListener('click', async (e) => {
      const editBtn = e.target.closest('.edit-topic-btn');
      if (editBtn) {
        const chipEl = editBtn.closest('.topic-chip');
        enterTopicEditMode(chipEl, editBtn.dataset.id, editBtn.dataset.name);
        return;
      }

      const saveBtn = e.target.closest('.save-topic-btn');
      if (saveBtn) {
        const chipEl = saveBtn.closest('.topic-chip');
        await saveTopicEdit(chipEl, saveBtn.dataset.id);
        return;
      }

      const cancelBtn = e.target.closest('.cancel-topic-edit-btn');
      if (cancelBtn) {
        await loadTopicsMaster();
        return;
      }

      const deleteBtn = e.target.closest('.delete-topic-btn');
      if (deleteBtn) {
        await deleteTopicById(deleteBtn.dataset.id, deleteBtn.dataset.name);
      }
    });

    tagsContainer.addEventListener('keydown', async (e) => {
      const input = e.target.closest('.edit-topic-input');
      if (!input) return;

      const chipEl = input.closest('.topic-chip');
      const saveBtn = chipEl ? chipEl.querySelector('.save-topic-btn') : null;
      const topicId = saveBtn ? saveBtn.dataset.id : chipEl?.dataset.id;

      if (e.key === 'Enter') {
        e.preventDefault();
        if (topicId) {
          await saveTopicEdit(chipEl, topicId);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        await loadTopicsMaster();
      }
    });
  }
});
