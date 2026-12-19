// --- Admin User Management Script ---

const VALID_TEACHER_PERMISSIONS = ['nil', 'edit', 'delete', 'all'];

function normalizeTeacherPermission(perm) {
  const val = String(perm || 'nil').trim().toLowerCase();
  return VALID_TEACHER_PERMISSIONS.includes(val) ? val : 'nil';
}

document.addEventListener('DOMContentLoaded', () => {
  // Fetch and render users for Admin
  window.loadAdminUsers = async function() {
    try {
      const res = await fetch('/api/admin/users');
      const data = await res.json();
      if (data.success) {
        const tbody = document.getElementById('userTableBody');
        if (!tbody) return;
        tbody.innerHTML = '';
        data.users.forEach(user => {
          const topicsStr = Array.isArray(user.assignedTopics) ? user.assignedTopics.join(', ') : (user.assignedQuiz || 'default');
          const encodedTopics = encodeURIComponent(JSON.stringify(Array.isArray(user.assignedTopics) ? user.assignedTopics : []));
          const encodedUsername = encodeURIComponent(user.username || '');
          const teacherPerm = normalizeTeacherPermission(user.teacherPermission);
          tbody.innerHTML += `
            <tr class="border-b border-white/5 hover:bg-white/5 transition-colors">
              <td class="px-4 py-3 text-xs text-slate-200">${user.username}</td>
              <td class="px-4 py-3 text-xs text-slate-300 capitalize">${user.role}</td>
              <td class="px-4 py-3 text-xs text-purple-300">${topicsStr}</td>
              <td class="px-4 py-3 text-xs text-amber-300 uppercase">${user.role === 'teacher' ? teacherPerm : '-'}</td>
              <td class="px-4 py-3 text-xs text-right space-x-2">
                <button type="button" onclick='openEditModal("${user._id}", decodeURIComponent("${encodedUsername}"), "${user.role}", JSON.parse(decodeURIComponent("${encodedTopics}")), "${teacherPerm}")' title="Edit User" class="p-1.5 rounded-lg text-amber-300 hover:text-amber-200 hover:bg-amber-500/20 transition-colors">
                  <span data-icon="pencil" class="w-4 h-4"></span>
                </button>
                <button type="button" onclick="deleteUser('${user._id}')" title="Delete User" class="p-1.5 rounded-lg text-rose-300 hover:text-rose-200 hover:bg-rose-500/20 transition-colors">
                  <span data-icon="trash-2" class="w-4 h-4"></span>
                </button>
              </td>
            </tr>
          `;
        });

        if (typeof window.renderProjectIcons === 'function') {
          window.renderProjectIcons(tbody);
        }
      }
    } catch (err) {
      console.error('Failed to load users:', err);
    }
  };

  // Create New User Handler
  const createUserForm = document.getElementById('createUserForm');
  const addUserBtn = createUserForm?.querySelector('button[type="submit"]');

  function syncAddUserButtonState() {
    if (!createUserForm || !addUserBtn) return;
    const hasUsername = Boolean(document.getElementById('new-username')?.value.trim());
    const hasPassword = Boolean(document.getElementById('new-password')?.value.trim());
    const hasTopic = document.querySelectorAll('input[name="selectedTopics"]:checked').length > 0;
    const isValid = hasUsername && hasPassword && hasTopic;

    addUserBtn.disabled = !isValid;
    addUserBtn.classList.toggle('opacity-50', !isValid);
    addUserBtn.classList.toggle('cursor-not-allowed', !isValid);
  }

  if (createUserForm) {
    syncAddUserButtonState();
    createUserForm.addEventListener('input', syncAddUserButtonState);
    createUserForm.addEventListener('change', syncAddUserButtonState);

    createUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('new-username').value.trim();
      const password = document.getElementById('new-password').value.trim();
      const role = document.getElementById('new-role').value;
      const teacherPermission = normalizeTeacherPermission(
        document.getElementById('new-teacher-permission')?.value
      );

      const checkedBoxes = document.querySelectorAll('input[name="selectedTopics"]:checked');
      const assignedTopics = Array.from(checkedBoxes).map(cb => cb.value);

      if (!username || !password || assignedTopics.length === 0) {
        alert('Please enter username, password, and select at least one topic.');
        syncAddUserButtonState();
        return;
      }

      try {
        const res = await fetch('/api/admin/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, role, assignedTopics, teacherPermission })
        });
        const data = await res.json();
        if (data.success) {
          alert('User created successfully!');
          createUserForm.reset();
          document.querySelectorAll('input[name="selectedTopics"]').forEach(cb => cb.checked = false);
          syncAddUserButtonState();
          loadAdminUsers();
        } else {
          alert(data.message);
        }
      } catch (err) {
        alert('Error creating user.');
      }
    });
  }

  // Delete User Handler
  window.deleteUser = async function(id) {
    if (!confirm('Are you sure you want to delete this user?')) return;
    try {
      const res = await fetch(`/api/admin/users/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        loadAdminUsers();
      } else {
        alert(data.message);
      }
    } catch (err) {
      alert('Error deleting user.');
    }
  };

  // Edit Modal Controllers
  window.openEditModal = function(id, username, role, assignedTopics, teacherPermission = 'nil') {
    document.getElementById('edit-user-id').value = id;
    document.getElementById('edit-username').value = username;
    document.getElementById('edit-password').value = '';
    document.getElementById('edit-role').value = role;

    const permSelect = document.getElementById('edit-teacher-permission');
    if (permSelect) {
      permSelect.value = normalizeTeacherPermission(teacherPermission);
    }

    const editCheckboxes = document.querySelectorAll('input[name="editSelectedTopics"]');
    editCheckboxes.forEach(cb => {
      cb.checked = Array.isArray(assignedTopics) && assignedTopics.includes(cb.value);
    });

    document.getElementById('editModal').classList.remove('hidden');
  };

  window.closeEditModal = function() {
    document.getElementById('editModal').classList.add('hidden');
  };

  // Edit User Form Submission Handler
  const editUserForm = document.getElementById('editUserForm');
  if (editUserForm) {
    editUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('edit-user-id').value;
      const username = document.getElementById('edit-username').value.trim();
      const password = document.getElementById('edit-password').value.trim();
      const role = document.getElementById('edit-role').value;
      const teacherPermission = normalizeTeacherPermission(
        document.getElementById('edit-teacher-permission')?.value
      );

      const checkedBoxes = document.querySelectorAll('input[name="editSelectedTopics"]:checked');
      const assignedTopics = Array.from(checkedBoxes).map(cb => cb.value);

      if (assignedTopics.length === 0) {
        alert('Please select at least one topic for the user.');
        return;
      }

      try {
        const res = await fetch(`/api/admin/users/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, role, assignedTopics, teacherPermission })
        });
        const data = await res.json();
        if (data.success) {
          alert('User updated successfully!');
          closeEditModal();
          loadAdminUsers();
        } else {
          alert(data.message);
        }
      } catch (err) {
        alert('Error updating user.');
      }
    });
  }
});

