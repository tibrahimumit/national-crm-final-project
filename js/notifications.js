import { db, auth } from './firebase-config.js';
import {
    collection,
    doc,
    getDocs,
    addDoc,
    updateDoc,
    deleteDoc,
    query,
    where,
    orderBy,
    serverTimestamp,
    Timestamp,
    writeBatch,
    limit,
    startAfter
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { PAGE_SIZE } from './config.js';
import { initSidebarGmail } from './gmail-auth.js';

// --- Configuration & State ---
let currentUser = null;
let notifications = [];   // Yüklenen tüm bildirimler (buffer)
let selectionMode = false;
let loadAllMode = false;  // Tümünü yükle modu

// --- Pagination State ---
let lastNotifDoc = null;
let hasMoreNotifs = true;
let isLoadingNotifs = false;

// IntersectionObserver - son kart görününce yükle
const notifsObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting && hasMoreNotifs && !isLoadingNotifs) {
            loadMoreNotifications();
        }
    });
}, { rootMargin: '200px' });

function setupNotifsObserver() {
    notifsObserver.disconnect();
    if (!hasMoreNotifs) return;
    const cards = document.querySelectorAll('#notificationsGrid .notification-card');
    if (cards.length === 0) return;
    notifsObserver.observe(cards[cards.length - 1]);
}

function showNotifsLoadingBar(show) {
    const bar = document.getElementById('notifsLoadingBar');
    if (bar) bar.style.display = show ? 'flex' : 'none';
}
const selectedNotifications = new Set();
const NOTIFICATIONS_COLLECTION = 'notifications';

// Calendar state
let calendarYear = new Date().getFullYear();
let calendarMonth = new Date().getMonth(); // 0-indexed
let calendarDateFilter = null; // null or Date object

// Birikimli takvim nokta tarihleri - asla temizlenmez
// Format: "YYYY-MM-DD" string'leri
const calendarDotDates = new Set();

// --- Badge State ---
let lastBadgeFetchTime = 0;
const BADGE_FETCH_COOLDOWN = 300000; // 5 dakika

// --- Initialization ---
export async function initNotifications(user) {
    currentUser = user;
    if (!currentUser) return;
    console.log("Notifications initialized for:", currentUser.uid);
    setTimeout(initSidebarGmail, 1000);
    await resetAndLoadNotifications();

    // Only setup UI handlers if we are on the notifications page
    if (document.getElementById('notificationsGrid')) {
        setupFilters();
        setupSelectionMode();
    }
}

// --- CRUD Operations ---

// Pagination: sıfırla ve baştan yükle
async function resetAndLoadNotifications() {
    lastNotifDoc = null;
    hasMoreNotifs = true;
    notifications = [];
    await loadMoreNotifications();
}

// Aktif filtre değerlerinden Firestore constraint listesi oluştur
function buildFirestoreConstraints() {
    const typeVal = document.getElementById('filterType')?.value || 'all';
    const statusVal = document.getElementById('filterStatus')?.value || 'all';
    const dateVal = document.getElementById('filterDate')?.value || 'all';
    const sortVal = document.getElementById('sortNotifications')?.value || 'date-desc';

    const constraints = [];
    const now = new Date();

    // Tür filtresi (type)
    if (typeVal !== 'all') {
        constraints.push(where('type', '==', typeVal));
    }

    // Durum filtresi (isRead)
    if (statusVal === 'unread') constraints.push(where('isRead', '==', false));
    else if (statusVal === 'read') constraints.push(where('isRead', '==', true));

    // Tarih filtresi: takvim günü seçiliyse onu kullan, yoksa dropdown
    if (calendarDateFilter) {
        const dayStart = Timestamp.fromDate(new Date(calendarDateFilter.getFullYear(), calendarDateFilter.getMonth(), calendarDateFilter.getDate(), 0, 0, 0));
        const dayEnd = Timestamp.fromDate(new Date(calendarDateFilter.getFullYear(), calendarDateFilter.getMonth(), calendarDateFilter.getDate(), 23, 59, 59, 999));
        constraints.push(where('date', '>=', dayStart));
        constraints.push(where('date', '<=', dayEnd));
    } else if (dateVal === 'today') {
        const start = Timestamp.fromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
        constraints.push(where('date', '>=', start));
    } else if (dateVal === 'week') {
        const s = new Date(now); s.setDate(now.getDate() - 7);
        constraints.push(where('date', '>=', Timestamp.fromDate(s)));
    } else if (dateVal === 'month') {
        constraints.push(where('date', '>=', Timestamp.fromDate(new Date(now.getFullYear(), now.getMonth(), 1))));
    }

    // Sıralama
    const sortDir = sortVal === 'date-asc' ? 'asc' : 'desc';
    constraints.push(orderBy('date', sortDir));

    return constraints;
}

// Firestore'dan sonraki PAGE_SIZE kaydı yükle
async function loadMoreNotifications() {
    if (!currentUser || isLoadingNotifs || !hasMoreNotifs) return;
    isLoadingNotifs = true;
    showNotifsLoadingBar(true);

    try {
        const notificationsRef = collection(db, NOTIFICATIONS_COLLECTION, currentUser.uid, 'items');
        const constraints = [...buildFirestoreConstraints()];
        if (!loadAllMode) {
            constraints.push(limit(PAGE_SIZE));
            if (lastNotifDoc) constraints.push(startAfter(lastNotifDoc));
        }
        const q = query(notificationsRef, ...constraints);

        const querySnapshot = await getDocs(q);

        if (querySnapshot.empty) {
            hasMoreNotifs = false;
            renderNotifications();
            return;
        }

        lastNotifDoc = loadAllMode ? null : querySnapshot.docs[querySnapshot.docs.length - 1];
        hasMoreNotifs = loadAllMode ? false : querySnapshot.docs.length === PAGE_SIZE;

        querySnapshot.forEach((docSnap) => {
            const data = docSnap.data();
            notifications.push({ id: docSnap.id, ...data });
            // Tarihi birikimli Set'e ekle
            if (data.date) {
                const d = typeof data.date.toDate === 'function' ? data.date.toDate() : new Date(data.date);
                if (!isNaN(d)) {
                    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
                    calendarDotDates.add(key);
                }
            }
        });

        renderNotifications();
        updateUnreadCount();
        updateSelectionUI();
    } catch (error) {
        console.error("Error loading notifications:", error);
    } finally {
        isLoadingNotifs = false;
        showNotifsLoadingBar(false);
    }

    // finally'den sonra: filtre sonucu yeterliyse daha fazla yükle
    const filtered = getFilteredNotifications();
    if (filtered.length < PAGE_SIZE && hasMoreNotifs) {
        await loadMoreNotifications();
    }
}

// Mevcut filtreleri uygular, filtreli bildirimleri döner (render etmez)
function getFilteredNotifications() {
    const typeVal = document.getElementById('filterType')?.value || 'all';
    const statusVal = document.getElementById('filterStatus')?.value || 'all';
    const dateVal = document.getElementById('filterDate')?.value || 'all';
    const searchVal = document.getElementById('notificationSearch')?.value.toLowerCase().trim() || '';

    if (searchVal.length === 1) return []; // 1 karakter: bekleme

    return notifications.filter(n => {
        const matchesType = typeVal === 'all' || n.type === typeVal;
        let matchesStatus = true;
        if (statusVal === 'unread') matchesStatus = !n.isRead;
        else if (statusVal === 'read') matchesStatus = n.isRead;

        let matchesDate = true;
        const nDate = n.date ? (typeof n.date.toDate === 'function' ? n.date.toDate() : new Date(n.date)) : null;
        if (dateVal !== 'all' && nDate) {
            const now = new Date();
            const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            if (dateVal === 'today') matchesDate = nDate >= startOfDay;
            else if (dateVal === 'week') { const s = new Date(now); s.setDate(now.getDate() - 7); matchesDate = nDate >= s; }
            else if (dateVal === 'month') matchesDate = nDate >= new Date(now.getFullYear(), now.getMonth(), 1);
        }

        let matchesCalendar = true;
        if (calendarDateFilter && nDate) {
            matchesCalendar = nDate.getFullYear() === calendarDateFilter.getFullYear() &&
                nDate.getMonth() === calendarDateFilter.getMonth() &&
                nDate.getDate() === calendarDateFilter.getDate();
        }

        const matchesSearch = !searchVal || searchVal.length < 2 ||
            n.title?.toLowerCase().includes(searchVal) ||
            n.description?.toLowerCase().includes(searchVal);

        return matchesType && matchesStatus && matchesDate && matchesCalendar && matchesSearch;
    });
}

// Add New Notification
export async function addNotification(notificationData) {
    if (!currentUser) return;

    try {
        const notificationsRef = collection(db, NOTIFICATIONS_COLLECTION, currentUser.uid, 'items');

        const dateTimestamp = notificationData.date instanceof Date
            ? Timestamp.fromDate(notificationData.date)
            : (notificationData.date ? Timestamp.fromDate(new Date(notificationData.date)) : Timestamp.fromDate(new Date()));

        const newNotification = {
            ...notificationData,
            date: dateTimestamp,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            isRead: false,
            addedToCalendar: false,
            createdBy: currentUser.email,
            createdByName: currentUser.displayName
        };

        const docRef = await addDoc(notificationsRef, newNotification);
        console.log("Notification added with ID: ", docRef.id);

        // Update local state without full Firestore re-fetch
        const localNotif = {
            id: docRef.id,
            ...newNotification,
            createdAt: { toDate: () => new Date(), seconds: Date.now() / 1000 },
            updatedAt: { toDate: () => new Date(), seconds: Date.now() / 1000 }
        };
        notifications.unshift(localNotif);
        renderNotifications();
        updateUnreadCount();
        return docRef.id;
    } catch (error) {
        console.error("Error adding notification:", error);
        throw error;
    }
}

// Update Notification (e.g., mark as read, added to calendar)
export async function updateNotification(notificationId, updateData) {
    if (!currentUser) return;

    try {
        const notificationRef = doc(db, NOTIFICATIONS_COLLECTION, currentUser.uid, 'items', notificationId);
        await updateDoc(notificationRef, {
            ...updateData,
            updatedAt: serverTimestamp()
        });

        // Update local state without full reload for better performance
        const index = notifications.findIndex(n => n.id === notificationId);
        if (index !== -1) {
            notifications[index] = { ...notifications[index], ...updateData };
            renderNotifications();
            updateUnreadCount();
        }
    } catch (error) {
        console.error("Error updating notification:", error);
    }
}

// Delete Notification
export async function deleteNotification(notificationId) {
    if (!currentUser) return;

    if (!confirm("Bu bildirimi silmek istediğinizden emin misiniz?")) return;

    try {
        await deleteDoc(doc(db, NOTIFICATIONS_COLLECTION, currentUser.uid, 'items', notificationId));
        notifications = notifications.filter(n => n.id !== notificationId);
        selectedNotifications.delete(notificationId);
        renderNotifications();
        updateUnreadCount();
        updateSelectionUI();
    } catch (error) {
        console.error("Error deleting notification:", error);
    }
}

// --- Filtering & Sorting ---

// --- Event Listeners ---
function setupFilters() {
    const filterType = document.getElementById('filterType');
    const filterStatus = document.getElementById('filterStatus');
    const filterDate = document.getElementById('filterDate');
    const sortFilter = document.getElementById('sortNotifications');
    const searchInput = document.getElementById('notificationSearch');

    const addListener = (el, event, handler) => {
        if (el) el.addEventListener(event, handler);
    };

    const triggerWithAutoLoad = () => {
        renderNotifications();
        const filtered = getFilteredNotifications();
        if (filtered.length < PAGE_SIZE && hasMoreNotifs && !isLoadingNotifs) {
            loadMoreNotifications();
        }
    };

    addListener(filterType, 'change', () => resetAndLoadNotifications());
    addListener(filterStatus, 'change', () => resetAndLoadNotifications());
    addListener(filterDate, 'change', () => resetAndLoadNotifications());
    addListener(sortFilter, 'change', () => resetAndLoadNotifications());

    if (searchInput) {
        searchInput.addEventListener('input', () => {
            const val = searchInput.value;
            if (val.length === 0 || val.length >= 2) triggerWithAutoLoad();
        });
    }

    // Clear Filters
    const clearBtn = document.getElementById('clearFiltersBtn');
    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            if (filterType) filterType.value = 'all';
            if (filterStatus) filterStatus.value = 'all';
            if (filterDate) filterDate.value = 'all';
            if (sortFilter) sortFilter.value = 'date-desc';
            if (searchInput) searchInput.value = '';
            calendarDateFilter = null;
            buildCalendar();
            resetAndLoadNotifications();
        });
    }

    // Tümünü yükle toggle
    const loadAllToggle = document.getElementById('loadAllToggle');
    if (loadAllToggle) {
        loadAllToggle.addEventListener('change', () => {
            loadAllMode = loadAllToggle.checked;
            updateLoadAllToggleUI(loadAllToggle.checked);
            resetAndLoadNotifications();
        });
    }

    // Calendar navigation
    const calPrev = document.getElementById('calPrevMonth');
    const calNext = document.getElementById('calNextMonth');
    const calClear = document.getElementById('calClearFilter');
    const calGotoToday = document.getElementById('calGotoToday');

    if (calPrev) {
        calPrev.addEventListener('click', () => {
            calendarMonth--;
            if (calendarMonth < 0) { calendarMonth = 11; calendarYear--; }
            buildCalendar();
        });
    }
    if (calNext) {
        calNext.addEventListener('click', () => {
            calendarMonth++;
            if (calendarMonth > 11) { calendarMonth = 0; calendarYear++; }
            buildCalendar();
        });
    }
    if (calClear) {
        calClear.addEventListener('click', () => {
            calendarDateFilter = null;
            buildCalendar();
            resetAndLoadNotifications();
        });
    }
    if (calGotoToday) {
        calGotoToday.addEventListener('click', () => {
            const now = new Date();
            calendarYear = now.getFullYear();
            calendarMonth = now.getMonth();
            buildCalendar();
        });
    }
}

// --- Mini Calendar ---

function buildCalendar() {
    const grid = document.getElementById('calendarGrid');
    const titleEl = document.getElementById('calMonthYear');
    const clearBtn = document.getElementById('calClearFilter');
    if (!grid || !titleEl) return;

    const monthNames = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
        'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
    titleEl.textContent = `${monthNames[calendarMonth]} ${calendarYear}`;

    const notifDays = new Set();
    calendarDotDates.forEach(key => {
        const [y, m, dy] = key.split('-').map(Number);
        if (y === calendarYear && m === calendarMonth) {
            notifDays.add(dy);
        }
    });

    const today = new Date();
    const firstDay = new Date(calendarYear, calendarMonth, 1);
    const lastDay = new Date(calendarYear, calendarMonth + 1, 0);

    let startDow = firstDay.getDay();
    startDow = startDow === 0 ? 6 : startDow - 1;

    let html = '';
    for (let i = 0; i < startDow; i++) {
        html += '<div class="cal-day empty"></div>';
    }
    for (let day = 1; day <= lastDay.getDate(); day++) {
        const isToday = today.getFullYear() === calendarYear &&
            today.getMonth() === calendarMonth &&
            today.getDate() === day;
        const hasNotif = notifDays.has(day);
        const isSelected = calendarDateFilter &&
            calendarDateFilter.getFullYear() === calendarYear &&
            calendarDateFilter.getMonth() === calendarMonth &&
            calendarDateFilter.getDate() === day;

        let cls = 'cal-day';
        if (isToday) cls += ' cal-today';
        if (hasNotif) cls += ' cal-has-notif';
        if (isSelected) cls += ' cal-selected';

        html += `<div class="${cls}" onclick="window.calendarDayClick(${day})">${day}</div>`;
    }
    grid.innerHTML = html;

    if (clearBtn) {
        clearBtn.classList.toggle('visible', !!calendarDateFilter);
    }
}

window.calendarDayClick = (day) => {
    const clicked = new Date(calendarYear, calendarMonth, day);
    if (calendarDateFilter &&
        calendarDateFilter.getFullYear() === calendarYear &&
        calendarDateFilter.getMonth() === calendarMonth &&
        calendarDateFilter.getDate() === day) {
        calendarDateFilter = null;
    } else {
        calendarDateFilter = clicked;
    }
    buildCalendar();
    resetAndLoadNotifications();
};

function setupSelectionMode() {
    const selectModeBtn = document.getElementById('selectModeBtn');
    const selectAllBtn = document.getElementById('selectAllBtn');
    const deleteSelectedBtn = document.getElementById('deleteSelectedBtn');
    const exportDropdown = document.getElementById('exportDropdown');
    const downloadBtn = document.getElementById('downloadBtn');

    if (selectModeBtn) {
        selectModeBtn.addEventListener('click', toggleSelectMode);
    }

    if (selectAllBtn) {
        selectAllBtn.addEventListener('click', toggleSelectAll);
    }

    if (deleteSelectedBtn) {
        deleteSelectedBtn.addEventListener('click', deleteSelectedNotifications);
    }

    if (downloadBtn) {
        downloadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            exportDropdown.style.display = exportDropdown.style.display === 'block' ? 'none' : 'block';
        });
    }

    document.addEventListener('click', (e) => {
        if (exportDropdown && !downloadBtn.contains(e.target) && !exportDropdown.contains(e.target)) {
            exportDropdown.style.display = 'none';
        }
    });

    document.querySelectorAll('.export-option').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const format = e.currentTarget.getAttribute('data-format');
            exportSelectedNotifications(format);
            if (exportDropdown) exportDropdown.style.display = 'none';
        });
    });
}


// --- Rendering ---

function renderNotifications() {
    const container = document.getElementById('notificationsGrid');
    if (!container) return;
    buildCalendar();

    // Expose to AI panel
    window.allNotifications = notifications.map(n => ({
        ...n,
        read: n.isRead // normalize field name for AI panel
    }));

    container.innerHTML = '';

    const sortVal = document.getElementById('sortNotifications')?.value || 'date-desc';
    let filtered = getFilteredNotifications();

    filtered.sort((a, b) => {
        const toDate = (d) => {
            if (!d) return new Date(0);
            if (typeof d.toDate === 'function') return d.toDate();
            return new Date(d);
        };
        const dateA = toDate(a.date);
        const dateB = toDate(b.date);
        switch (sortVal) {
            case 'date-asc': return dateA - dateB;
            case 'priority': {
                const p = { urgent: 3, high: 2, medium: 1, low: 0 };
                return (p[b.priority] || 0) - (p[a.priority] || 0);
            }
            default: return dateB - dateA;
        }
    });

    const resultsCount = document.getElementById('resultsCount');
    if (resultsCount) resultsCount.textContent = filtered.length + (hasMoreNotifs ? '+' : '');

    if (filtered.length === 0) {
        const searchVal = document.getElementById('notificationSearch')?.value || '';
        if (searchVal.length === 1) {
            container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><p>Arama için en az 2 karakter girin.</p></div>`;
        } else if (!hasMoreNotifs) {
            container.innerHTML = `
                <div class="empty-state">
                    <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" style="color: #ccc; margin-bottom: 15px;">
                        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
                        <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
                    </svg>
                    <p>Bildirim bulunamadı.</p>
                </div>
            `;
        }
        setupNotifsObserver();
        return;
    }

    filtered.forEach(n => {
        const card = createNotificationCard(n);
        container.appendChild(card);
    });

    setupNotifsObserver();

    if (filtered.length < PAGE_SIZE && hasMoreNotifs && !isLoadingNotifs) {
        loadMoreNotifications();
    }
}

function createNotificationCard(n) {
    const card = document.createElement('div');
    card.className = `notification-card priority-${n.priority || 'medium'} ${n.isRead ? 'read' : 'unread'}`;

    const isSelected = selectedNotifications.has(n.id);
    const selectionCheckbox = `
        <div class="notification-selection-checkbox" style="display: ${selectionMode ? 'flex' : 'none'}; margin-right: 15px;">
            <input type="checkbox" class="select-notification-cb" data-id="${n.id}" ${isSelected ? 'checked' : ''} onchange="toggleNotificationSelection('${n.id}', this.checked)">
        </div>
    `;

    card.innerHTML = `
        <div style="display: flex; width: 100%;">
            ${selectionCheckbox}
            <div style="flex: 1;">
                <div class="notification-header">
                    <h3 class="notification-title">${escapeHtml(n.title)}</h3>
                    <div style="display: flex; align-items: center;">
                        <span class="notification-time">${formatDate(n.date)}</span>
                    </div>
                </div>
                
                <div class="notification-body">
                    <p class="notification-description">${escapeHtml(n.description || '')}</p>
                    <div class="notification-meta">
                        <span style="text-transform: capitalize;">${getIconForType(n.type)} ${n.type}</span>
                        ${n.organizationName ? `<span>• ${escapeHtml(n.organizationName)}</span>` : ''}
                    </div>
                </div>

                <div class="notification-footer">
                    ${getGoogleCalendarButton(n)}
                    
                    <div class="notification-actions">
                        <div class="read-checkbox-wrapper" style="display: flex; align-items: center; margin-right: 10px; gap: 5px; cursor: pointer;">
                             <input type="checkbox" id="read_cb_${n.id}" ${n.isRead ? 'checked' : ''} onchange="toggleRead('${n.id}', this.checked)" style="cursor: pointer; width: 16px; height: 16px;">
                             <label for="read_cb_${n.id}" style="font-size: 13px; color: #666; cursor: pointer; user-select: none;">Okundu</label>
                        </div>

                        <button class="action-btn edit" onclick="editNotification('${n.id}')" title="Düzenle">
                             <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                        </button>
                        <button class="action-btn delete" onclick="deleteNotificationWrapper('${n.id}')" title="Sil">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;
    card.addEventListener('click', (e) => {
        if (!selectionMode) return;
        if (e.target.type === 'checkbox' || e.target.closest('button') || e.target.closest('a') || e.target.closest('.read-checkbox-wrapper')) return;
        const cb = card.querySelector('.select-notification-cb');
        if (cb) cb.click();
    });

    return card;
}


// --- Selection Mode Functions ---

function toggleSelectMode() {
    selectionMode = !selectionMode;
    const selectModeBtn = document.getElementById('selectModeBtn');
    const selectionActions = document.getElementById('selectionActions');

    if (selectionMode) {
        updateSelectButtonText();
        selectModeBtn.style.background = '#FEF2F2';
        selectModeBtn.style.color = '#DC2626';
        selectModeBtn.style.borderColor = '#FECACA';
        selectionActions.style.display = 'flex';
    } else {
        selectModeBtn.textContent = 'Seç';
        selectModeBtn.style.background = '#F3F4F6';
        selectModeBtn.style.color = '#4B5563';
        selectModeBtn.style.borderColor = '#E5E7EB';
        selectionActions.style.display = 'none';
        selectedNotifications.clear();
    }

    renderNotifications();
    updateSelectionUI();
}

window.toggleNotificationSelection = (id, checked) => {
    if (checked) {
        selectedNotifications.add(id);
    } else {
        selectedNotifications.delete(id);
    }
    updateSelectionUI();
    updateSelectButtonText();
};

function updateSelectButtonText() {
    const selectModeBtn = document.getElementById('selectModeBtn');
    if (selectModeBtn && selectionMode) {
        const count = selectedNotifications.size;
        selectModeBtn.textContent = `${count} Seçildi (İptal)`;
    }
}

function toggleSelectAll() {
    const visibleIds = Array.from(document.querySelectorAll('.select-notification-cb')).map(cb => cb.getAttribute('data-id'));
    const allSelected = visibleIds.every(id => selectedNotifications.has(id));

    if (allSelected) {
        visibleIds.forEach(id => selectedNotifications.delete(id));
    } else {
        visibleIds.forEach(id => selectedNotifications.add(id));
    }
    renderNotifications();
    updateSelectionUI();
    updateSelectButtonText();
}

function updateSelectionUI() {
    if (!document.getElementById('notificationsGrid')) return;

    const selectAllBtn = document.getElementById('selectAllBtn');

    if (selectAllBtn) {
        const visibleIds = Array.from(document.querySelectorAll('.select-notification-cb')).map(cb => cb.getAttribute('data-id'));
        if (visibleIds.length > 0 && visibleIds.every(id => selectedNotifications.has(id))) {
            selectAllBtn.textContent = 'Seçimi Kaldır';
        } else {
            selectAllBtn.textContent = 'Tümünü Seç';
        }
    }
    updateSelectButtonText();
}

async function deleteSelectedNotifications() {
    if (selectedNotifications.size === 0) return;

    if (!confirm(`${selectedNotifications.size} adet bildirimi silmek istediğinizden emin misiniz?`)) return;

    const batch = writeBatch(db);
    selectedNotifications.forEach(id => {
        const ref = doc(db, NOTIFICATIONS_COLLECTION, currentUser.uid, 'items', id);
        batch.delete(ref);
    });

    try {
        await batch.commit();
        notifications = notifications.filter(n => !selectedNotifications.has(n.id));
        selectedNotifications.clear();
        renderNotifications();
        updateUnreadCount();
        updateSelectionUI();
    } catch (error) {
        console.error("Error batch deleting:", error);
        alert("Bir hata oluştu: " + error.message);
    }
}

function exportSelectedNotifications(format) {
    let dataToExport = notifications.filter(n => selectedNotifications.has(n.id));

    if (dataToExport.length === 0) {
        const typeVal = document.getElementById('filterType')?.value || 'all';
        const statusVal = document.getElementById('filterStatus')?.value || 'all';

        dataToExport = notifications.filter(n => {
            const matchesType = typeVal === 'all' || n.type === typeVal;
            let matchesStatus = true;
            if (statusVal === 'unread') matchesStatus = !n.isRead;
            else if (statusVal === 'read') matchesStatus = n.isRead;
            return matchesType && matchesStatus;
        });
    }

    if (dataToExport.length === 0) {
        alert("Dışa aktarılacak veri bulunamadı.");
        return;
    }

    const formattedData = dataToExport.map(n => ({
        'Başlık': n.title,
        'Açıklama': n.description || '',
        'Tip': n.type,
        'Öncelik': n.priority,
        'Tarih': n.date ? (typeof n.date.toDate === 'function' ? n.date.toDate() : new Date(n.date)).toLocaleString('tr-TR') : '-',
        'Durum': n.isRead ? 'Okundu' : 'Okunmadı',
        'Organizasyon': n.organizationName || '-'
    }));

    const dateStr = new Date().toISOString().split('T')[0];
    const fileName = `National_CRM_Bildirimler_${dateStr}`;

    if (typeof XLSX === 'undefined') {
        alert("Excel kütüphanesi yüklenemedi.");
        return;
    }

    if (format === 'xlsx') {
        const ws = XLSX.utils.json_to_sheet(formattedData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Bildirimler");
        XLSX.writeFile(wb, `${fileName}.xlsx`);
    } else if (format === 'csv') {
        const ws = XLSX.utils.json_to_sheet(formattedData);
        const csv = XLSX.utils.sheet_to_csv(ws);
        const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${fileName}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    } else if (format === 'json') {
        const jsonData = JSON.stringify(formattedData, null, 2);
        const blob = new Blob([jsonData], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${fileName}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }
}


// --- Badge & Unread Count ---
// getCountFromServer KALDIRILDI — local array'den sayıyoruz, 0 Firestore aggregation kullanıyoruz.

function updateBadgeUI(unreadCount) {
    const badge = document.getElementById('notificationBadge');
    if (badge) {
        badge.textContent = unreadCount > 0 ? unreadCount : '';
        badge.style.display = unreadCount > 0 ? 'flex' : 'none';
    }

    if (document.getElementById('notificationsGrid')) {
        document.title = unreadCount > 0
            ? `(${unreadCount}) National CRM - Bildirimler`
            : 'National CRM - Bildirimler';
    }
}

function updateUnreadCount() {
    // Local array'den say — Firestore'a gidilmez
    const unreadCount = notifications.filter(n => !n.isRead).length;
    updateBadgeUI(unreadCount);
}

// Sadece badge için hafif init (notifications.html dışındaki sayfalar için)
// getDocs + limit kullanır, getCountFromServer KULLANMAZ
export async function initNotificationsBadge(user) {
    currentUser = user;
    if (!currentUser) return;

    // Cooldown kontrolü — aynı session'da tekrar tetiklenmesin
    const now = Date.now();
    if (now - lastBadgeFetchTime < BADGE_FETCH_COOLDOWN) return;

    lastBadgeFetchTime = now;

    // Eğer local data varsa (notifications.html açıksa) oradan say
    if (notifications.length > 0) {
        updateUnreadCount();
        return;
    }

    // Diğer sayfalar için (dashboard vs): getDocs + limit(50) — aggregation yok
    try {
        const notificationsRef = collection(db, NOTIFICATIONS_COLLECTION, currentUser.uid, 'items');
        const q = query(
            notificationsRef,
            where('isRead', '==', false),
            limit(50)
        );
        const snap = await getDocs(q);
        updateBadgeUI(snap.size);
    } catch (error) {
        console.error("Error fetching badge count:", error);
    }
}


// --- Toggle switch görsel güncelleme ---
function updateLoadAllToggleUI(active) {
    const track = document.getElementById('loadAllTrack');
    const thumb = document.getElementById('loadAllThumb');
    const label = document.getElementById('loadAllLabel');
    if (track) track.style.background = active ? '#f59e0b' : '#d1d5db';
    if (thumb) thumb.style.left = active ? '15px' : '2px';
    if (label) {
        label.style.borderColor = active ? '#fcd34d' : '#e0e0e0';
        label.style.background = active ? '#fffbeb' : 'white';
    }
}


export function generateGoogleCalendarUrl(n) {
    if (!n.title || !n.date) return '';

    const dateObj = typeof n.date?.toDate === 'function' ? n.date.toDate() : new Date(n.date);
    const startDate = dateObj.toISOString().replace(/-|:|\.\d\d\d/g, "");

    const endDateObj = new Date(dateObj.getTime() + 60 * 60 * 1000);
    const endDate = endDateObj.toISOString().replace(/-|:|\.\d\d\d/g, "");

    const title = encodeURIComponent(n.title);
    const details = encodeURIComponent(n.description || '');
    const location = encodeURIComponent(n.organizationName || '');

    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&details=${details}&location=${location}&dates=${startDate}/${endDate}`;
}

function getGoogleCalendarButton(n) {
    if (!n.title || !n.date) return '';

    if (n.addedToCalendar) {
        return `
            <span class="google-calendar-btn added" title="Takvime Eklendi">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"></path></svg>
                Takvime Eklendi
            </span>
         `;
    }

    const url = generateGoogleCalendarUrl(n);

    return `
        <a href="${url}" target="_blank" class="google-calendar-btn" onclick="markAsAddedToCalendar('${n.id}')">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
            Takvime Ekle
        </a>
    `;
}


function getIconForType(type) {
    switch (type) {
        case 'meeting': return '📅';
        case 'reminder': return '⏰';
        case 'note': return '📝';
        case 'event': return '🎉';
        case 'call': return '📞';
        default: return '📌';
    }
}

function formatDate(timestamp) {
    if (!timestamp) return '';
    const date = typeof timestamp.toDate === 'function' ? timestamp.toDate() : new Date(timestamp);
    return date.toLocaleString('tr-TR', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function escapeHtml(text) {
    if (!text) return '';
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// --- Modal & Form Logic ---

export function setupNotificationModal() {
    const modal = document.getElementById('notificationModal');
    const form = document.getElementById('notificationForm');
    const closeBtn = document.getElementById('closeNotificationModal');
    const cancelBtn = document.getElementById('cancelNotificationBtn');

    if (!modal || !form) return;

    const closeModal = () => modal.classList.remove('active');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);

    window.openNotificationModal = (existingData = null) => {
        modal.classList.add('active');
        const isEditing = !!existingData && !!existingData.id;

        if (isEditing) {
            document.getElementById('modalTitle').textContent = 'Bildirimi Düzenle';
            document.getElementById('notificationId').value = existingData.id;
            document.getElementById('title').value = existingData.title || '';
            document.getElementById('type').value = existingData.type || 'note';
            document.getElementById('priority').value = existingData.priority || 'medium';
            document.getElementById('description').value = existingData.description || '';
            document.getElementById('notificationOrganizationName').value = existingData.organizationName || '';

            if (existingData.date) {
                try {
                    const d = existingData.date.toDate ? existingData.date.toDate() : new Date(existingData.date);
                    const dLocal = new Date(d.getTime() - (d.getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
                    document.getElementById('date').value = dLocal;
                } catch (e) {
                    console.error("Error formatting date:", e);
                }
            }
        } else {
            document.getElementById('modalTitle').textContent = 'Yeni Bildirim';
            form.reset();
            document.getElementById('notificationId').value = '';

            if (existingData) {
                if (existingData.title) document.getElementById('title').value = existingData.title;
                if (existingData.type) document.getElementById('type').value = existingData.type;
                if (existingData.priority) document.getElementById('priority').value = existingData.priority;
                if (existingData.description) document.getElementById('description').value = existingData.description;
                document.getElementById('notificationOrganizationName').value = existingData.organizationName || '';
            }

            if (!document.getElementById('date').value) {
                const now = new Date();
                const nowLocal = new Date(now.getTime() - (now.getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
                document.getElementById('date').value = nowLocal;
            }
        }
    };

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const btn = document.getElementById('saveNotificationBtn');
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Kaydediliyor...';

        const id = document.getElementById('notificationId').value;
        const isEditing = !!id;

        const data = {
            title: document.getElementById('title').value,
            type: document.getElementById('type').value,
            priority: document.getElementById('priority').value,
            description: document.getElementById('description').value,
            date: new Date(document.getElementById('date').value),
            organizationName: document.getElementById('notificationOrganizationName').value
        };

        try {
            if (isEditing) {
                await updateNotification(id, data);
            } else {
                const addToCal = confirm("Bu bildirimi Google Calendar'a eklemek ister misiniz?");
                const newId = await addNotification(data);

                if (addToCal) {
                    try {
                        const url = generateGoogleCalendarUrl(data);
                        if (url) {
                            window.open(url, '_blank');
                            await updateNotification(newId, { addedToCalendar: true });
                        }
                    } catch (err) {
                        console.error("Error generating calendar URL:", err);
                    }
                }
            }
            closeModal();
        } catch (error) {
            alert("Bir hata oluştu: " + error.message);
        } finally {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    });
}

// --- Global Expose for Inline HTML Handlers ---

window.toggleRead = (id, isRead) => {
    updateNotification(id, { isRead: isRead });
};

window.deleteNotificationWrapper = (id) => {
    console.log("Delete wrapper called for:", id);
    deleteNotification(id);
};

window.markAsAddedToCalendar = (id) => {
    updateNotification(id, { addedToCalendar: true });
};

window.editNotification = (id) => {
    const notification = notifications.find(n => n.id === id);
    if (notification && window.openNotificationModal) {
        window.openNotificationModal(notification);
    }
};