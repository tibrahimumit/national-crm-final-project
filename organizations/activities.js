// Activities Management Module
import { db, auth } from '../js/firebase-config.js';
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  Timestamp
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { showToast } from '../js/ui-utils.js';
import { PAGE_SIZE } from '../js/config.js';

// Activity type labels and icons
const ACTIVITY_TYPES = {
  incoming_call: {
    label: 'Gelen Arama',
    icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
      <polyline points="15 9 20 4 15 4 15 9"></polyline>
    </svg>`,
    class: 'incoming-call'
  },
  outgoing_call: {
    label: 'Giden Arama',
    icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
      <polyline points="9 15 4 20 9 20 9 15"></polyline>
    </svg>`,
    class: 'outgoing-call'
  },
  note: {
    label: 'Not',
    icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
      <polyline points="14 2 14 8 20 8"></polyline>
      <line x1="16" y1="13" x2="8" y2="13"></line>
      <line x1="16" y1="17" x2="8" y2="17"></line>
      <polyline points="10 9 9 9 8 9"></polyline>
    </svg>`,
    class: 'note'
  },
  meeting: {
    label: 'Toplantı',
    icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="16" y1="2" x2="16" y2="6"></line>
      <line x1="8" y1="2" x2="8" y2="6"></line>
      <line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>`,
    class: 'meeting'
  }
};

// Drawer state
let activityDrawer = null;
let currentActivityId = null;
let currentOrganizationId = null;
let unsubscribeActivities = null;

// Display-layer pagination state
let activitiesDisplayLimit = PAGE_SIZE;
let lastRenderedActivities = []; // Son renderda kullanılan filtreli liste

// IntersectionObserver - son tablo satırı görününce daha fazla göster
const activitiesObserver = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting && lastRenderedActivities.length > activitiesDisplayLimit) {
      activitiesDisplayLimit += PAGE_SIZE;
      _renderActivitiesSlice();
    }
  });
}, { rootMargin: '150px' });

function _setupActivitiesObserver() {
  activitiesObserver.disconnect();
  if (lastRenderedActivities.length <= activitiesDisplayLimit) return;
  const rows = document.querySelectorAll('#activitiesTableBody tr');
  if (rows.length === 0) return;
  activitiesObserver.observe(rows[rows.length - 1]);
}

function _renderActivitiesSlice() {
  const tableBody = document.getElementById('activitiesTableBody');
  if (!tableBody) return;
  const toShow = lastRenderedActivities.slice(0, activitiesDisplayLimit);
  tableBody.innerHTML = toShow.map(activity => _createActivityRow(activity)).join('');
  _setupActivitiesObserver();
  // Loading bar göster/gizle
  const bar = document.getElementById('activitiesLoadingBar');
  if (bar) bar.style.display = lastRenderedActivities.length > activitiesDisplayLimit ? 'flex' : 'none';
}

function showActivitiesLoadingBar(show) {
  const bar = document.getElementById('activitiesLoadingBar');
  if (bar) bar.style.display = show ? 'flex' : 'none';
}

/**
 * Initialize activity drawer
 */
export function initActivityDrawer() {
  activityDrawer = document.getElementById('activityDrawer');

  // Close drawer events
  const closeBtn = document.getElementById('closeActivityDrawer');
  const cancelBtn = document.getElementById('cancelActivityBtn');

  if (closeBtn) {
    closeBtn.addEventListener('click', closeActivityDrawer);
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', closeActivityDrawer);
  }

  // Save activity event
  const saveBtn = document.getElementById('saveActivityBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', handleSaveActivity);
  }

  // Auto-resize textarea as user types
  const contentTextarea = document.getElementById('activityContent');
  if (contentTextarea) {
    contentTextarea.addEventListener('input', () => {
      contentTextarea.style.height = 'auto';
      contentTextarea.style.height = contentTextarea.scrollHeight + 'px';
    });
  }

  // Close on overlay click
  if (activityDrawer) {
    activityDrawer.addEventListener('click', (e) => {
      if (e.target === activityDrawer) {
        closeActivityDrawer();
      }
    });
  }
}

/**
 * Open activity drawer for create/edit
 */
export function openActivityDrawer(organizationId, organizationData = null, activityId = null, activityData = null) {
  currentOrganizationId = organizationId;
  currentActivityId = activityId;

  // Store organization data for later use
  window.currentOrgData = organizationData;

  // Update drawer title
  const drawerTitle = document.getElementById('activityDrawerTitle');
  if (drawerTitle) {
    drawerTitle.textContent = activityId ? 'Aktiviteyi Düzenle' : 'Yeni Aktivite';
  }

  // Update save button text
  const saveBtn = document.getElementById('saveActivityBtn');
  if (saveBtn) {
    saveBtn.textContent = activityId ? 'Güncelle' : 'Kaydet';
  }

  // Reset form
  const form = document.getElementById('activityForm');
  if (form) {
    form.reset();
  }

  if (activityData) {
    // Edit mode - populate form
    document.getElementById('activityType').value = activityData.type || '';

    // Format date for datetime-local input (use local time, not UTC)
    if (activityData.date && activityData.date.seconds) {
      const date = new Date(activityData.date.seconds * 1000);
      const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
      const formattedDate = localDate.toISOString().slice(0, 16);
      document.getElementById('activityDate').value = formattedDate;
    }

    document.getElementById('activityContactPerson').value = activityData.contactPerson || '';
    document.getElementById('activityContactPhone').value = activityData.contactPhone || '';
    const contentEl = document.getElementById('activityContent');
    contentEl.value = activityData.content || '';
    // Trigger auto-resize after setting value
    contentEl.style.height = 'auto';
    contentEl.style.height = contentEl.scrollHeight + 'px';
  } else if (organizationData) {
    // Create mode - pre-fill from organization
    document.getElementById('activityContactPerson').value = organizationData.representativeName || '';
    document.getElementById('activityContactPhone').value = organizationData.phone || '';

    // Set current date/time in local timezone (datetime-local input uses local time)
    const now = new Date();
    const localNow = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    const formattedNow = localNow.toISOString().slice(0, 16);
    document.getElementById('activityDate').value = formattedNow;
  }

  // Open drawer
  if (activityDrawer) {
    activityDrawer.style.display = 'flex';
    setTimeout(() => {
      activityDrawer.classList.add('active');
    }, 10);
  }
}

/**
 * Close activity drawer
 */
export function closeActivityDrawer() {
  if (activityDrawer) {
    activityDrawer.classList.remove('active');
    setTimeout(() => {
      activityDrawer.style.display = 'none';
      currentActivityId = null;
    }, 300);
  }
}

/**
 * Handle save activity
 */
async function handleSaveActivity() {
  const saveBtn = document.getElementById('saveActivityBtn');
  const originalText = saveBtn.textContent;

  try {
    // Get form values
    const type = document.getElementById('activityType').value;
    const dateStr = document.getElementById('activityDate').value;
    const contactPerson = document.getElementById('activityContactPerson').value.trim();
    const contactPhone = document.getElementById('activityContactPhone').value.trim();
    const content = document.getElementById('activityContent').value.trim();

    // Validate
    if (!type) {
      showToast('Lütfen aktivite tipini seçin', 'error');
      return;
    }

    if (!dateStr) {
      showToast('Lütfen tarih seçin', 'error');
      return;
    }

    if (!contactPerson) {
      showToast('Lütfen kişi adını girin', 'error');
      return;
    }

    if (!content) {
      showToast('Lütfen not girin', 'error');
      return;
    }

    // Convert date string to Firestore Timestamp
    const date = new Date(dateStr);
    const timestamp = Timestamp.fromDate(date);

    // Get current user info
    const currentUser = auth.currentUser;
    if (!currentUser) {
      showToast('Oturum açmanız gerekiyor', 'error');
      return;
    }

    // Prepare activity data
    const activityData = {
      type,
      date: timestamp,
      contactPerson,
      contactPhone,
      content,
      updatedAt: Timestamp.now()
    };

    saveBtn.disabled = true;
    saveBtn.textContent = currentActivityId ? 'Güncelleniyor...' : 'Kaydediliyor...';

    if (currentActivityId) {
      // Update existing activity
      await updateActivity(currentOrganizationId, currentActivityId, activityData);
      showToast('Aktivite güncellendi', 'success');
    } else {
      // Create new activity
      activityData.createdById = currentUser.uid;
      activityData.createdBy = currentUser.email;
      activityData.createdByName = currentUser.displayName || currentUser.email;
      activityData.createdAt = Timestamp.now();

      // Add organization info for future use (cross-org activity viewing)
      if (window.currentOrgData) {
        activityData.organizationId = currentOrganizationId;
        activityData.organizationName = window.currentOrgData.companyName || '';
      }

      await createActivity(currentOrganizationId, activityData);
      showToast('Aktivite oluşturuldu', 'success');
    }

    closeActivityDrawer();

  } catch (error) {
    console.error('Aktivite kaydetme hatası:', error);
    showToast('Hata: ' + error.message, 'error');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = originalText;
  }
}

/**
 * Create a new activity
 */
export async function createActivity(organizationId, activityData) {
  const activitiesRef = collection(db, 'activities', organizationId, 'items');
  const docRef = await addDoc(activitiesRef, activityData);
  return docRef.id;
}

/**
 * Update an existing activity
 */
export async function updateActivity(organizationId, activityId, activityData) {
  const activityRef = doc(db, 'activities', organizationId, 'items', activityId);
  await updateDoc(activityRef, activityData);
}

/**
 * Delete an activity
 */
export async function deleteActivity(organizationId, activityId) {
  const activityRef = doc(db, 'activities', organizationId, 'items', activityId);
  await deleteDoc(activityRef);
}

/**
 * Get all activities for an organization
 */
export async function getActivities(organizationId) {
  const activitiesRef = collection(db, 'activities', organizationId, 'items');
  const q = query(activitiesRef, orderBy('date', 'desc'));
  const snapshot = await getDocs(q);

  return snapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data()
  }));
}

/**
 * Listen to activities in real-time
 */
export function listenToActivities(organizationId, callback) {
  // Store organization ID globally for edit/delete operations
  currentOrganizationId = organizationId;

  // Unsubscribe from previous listener if exists
  if (unsubscribeActivities) {
    unsubscribeActivities();
  }

  const activitiesRef = collection(db, 'activities', organizationId, 'items');
  const q = query(activitiesRef, orderBy('date', 'desc'));

  unsubscribeActivities = onSnapshot(q, (snapshot) => {
    const activities = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    callback(activities);
  }, (error) => {
    console.error('Aktivite dinleme hatası:', error);
    showToast('Aktiviteler yüklenemedi', 'error');
  });

  return unsubscribeActivities;
}

/**
 * Render activities table
 */
// Tek aktivite satırı HTML oluşturur
function _createActivityRow(activity) {
  const typeInfo = ACTIVITY_TYPES[activity.type] || ACTIVITY_TYPES.note;
  const date = activity.date ? new Date(activity.date.seconds * 1000) : new Date();
  const formattedDate = date.toLocaleDateString('tr-TR');
  const formattedTime = date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

  return `
    <tr>
      <td>
        <div class="activity-date">
          ${formattedDate}
          <span class="activity-time">${formattedTime}</span>
        </div>
      </td>
      <td>
        <div class="activity-type ${typeInfo.class}">
          ${typeInfo.icon}
          <span>${typeInfo.label}</span>
        </div>
      </td>
      <td>${activity.contactPerson || '-'}</td>
      <td>${activity.contactPhone || '-'}</td>
      <td>
        <div class="activity-content">${activity.content || '-'}</div>
      </td>
      <td>
        <div class="activity-creator">${activity.createdByName || activity.createdBy || '-'}</div>
      </td>
      <td>
        <div class="activity-actions">
          <button class="btn-icon notification-btn" onclick="window.openNotificationFromActivity('${activity.id}')" title="Bildirim Olarak Ekle">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
              <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
            </svg>
          </button>
          <button class="btn-icon edit-btn" onclick="window.editActivity('${activity.id}')" title="Düzenle">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
          <button class="btn-icon delete-btn" onclick="window.deleteActivityConfirm('${activity.id}')" title="Sil">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M3 6h18"></path>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      </td>
    </tr>
  `;
}

export function renderActivitiesTable(activities, isFiltered = false) {
  const tableBody = document.getElementById('activitiesTableBody');
  const emptyState = document.getElementById('activitiesEmpty');
  const tableWrapper = document.getElementById('activitiesTableWrapper');

  if (!tableBody) return;

  if (activities.length === 0) {
    if (tableWrapper) tableWrapper.style.display = 'none';
    if (emptyState) {
      emptyState.style.display = 'block';
      const title = document.getElementById('emptyStateTitle');
      const desc = document.getElementById('emptyStateDescription');
      const btn = document.getElementById('emptyStateButton');
      const svg = emptyState.querySelector('svg');
      if (isFiltered) {
        if (title) title.textContent = 'Sonuç Bulunamadı';
        if (desc) desc.textContent = 'Arama kriterlerinize uygun aktivite kaydı bulunamadı.';
        if (btn) btn.style.display = 'none';
        if (svg) svg.innerHTML = '<circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path><line x1="8" y1="8" x2="14" y2="14"></line><line x1="14" y1="8" x2="8" y2="14"></line>';
      } else {
        if (title) title.textContent = 'Henüz aktivite yok';
        if (desc) desc.textContent = 'Bu organizasyon için henüz aktivite kaydı bulunmuyor';
        if (btn) btn.style.display = 'inline-flex';
        if (svg) svg.innerHTML = '<path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"></path>';
      }
    }
    showActivitiesLoadingBar(false);
    return;
  }

  if (tableWrapper) tableWrapper.style.display = 'block';
  if (emptyState) emptyState.style.display = 'none';

  // Pagination: tam listeyi sakla, sadece ilk PAGE_SIZE'ı göster
  // Filtre değişince display limitini sıfırla
  if (lastRenderedActivities.length !== activities.length || isFiltered) {
    activitiesDisplayLimit = PAGE_SIZE;
  }
  lastRenderedActivities = activities;
  _renderActivitiesSlice();
}

/**
 * Store activities data globally for edit/delete handlers
 */
let activitiesData = [];

export function setActivitiesData(activities) {
  activitiesData = activities;
}

/**
 * Global edit activity handler
 */
window.editActivity = (activityId) => {
  const activity = activitiesData.find(a => a.id === activityId);
  if (activity && currentOrganizationId) {
    openActivityDrawer(currentOrganizationId, null, activityId, activity);
  }
};

/**
 * Global delete activity handler
 */
window.deleteActivityConfirm = async (activityId) => {
  if (confirm('Bu aktiviteyi silmek istediğinizden emin misiniz?')) {
    try {
      if (!currentOrganizationId) {
        showToast('Organizasyon ID bulunamadı', 'error');
        return;
      }
      await deleteActivity(currentOrganizationId, activityId);
      showToast('Aktivite silindi', 'success');
    } catch (error) {
      console.error('Aktivite silme hatası:', error);
      showToast('Silme işlemi başarısız: ' + error.message, 'error');
    }
  }
};

/**
 * Filter and search activities
 */
export function filterActivities(activities, filters) {
  let filtered = [...activities];

  // Filter by type
  if (filters.type && filters.type !== 'all') {
    filtered = filtered.filter(a => a.type === filters.type);
  }

  // Filter by date range
  if (filters.startDate) {
    const startTime = new Date(filters.startDate).getTime();
    filtered = filtered.filter(a => {
      const activityTime = a.date?.seconds ? a.date.seconds * 1000 : 0;
      return activityTime >= startTime;
    });
  }

  if (filters.endDate) {
    const endTime = new Date(filters.endDate).getTime() + (24 * 60 * 60 * 1000); // End of day
    filtered = filtered.filter(a => {
      const activityTime = a.date?.seconds ? a.date.seconds * 1000 : 0;
      return activityTime <= endTime;
    });
  }

  // Search in content, person, and phone
  if (filters.searchQuery) {
    const query = filters.searchQuery.toLowerCase();
    filtered = filtered.filter(a => {
      const content = (a.content || '').toLowerCase();
      const person = (a.contactPerson || '').toLowerCase();
      const phone = (a.contactPhone || '').toLowerCase();
      return content.includes(query) || person.includes(query) || phone.includes(query);
    });
  }

  return filtered;
}
