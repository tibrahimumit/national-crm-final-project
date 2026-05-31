import { db, auth } from '../js/firebase-config.js';
import {
    collection,
    doc,
    getDocs,
    addDoc,
    updateDoc,
    deleteDoc,
    query,
    orderBy,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast } from '../js/ui-utils.js';

// ──────────────────────────────────────────────
// State
// ──────────────────────────────────────────────
let currentLeadId = null;
let currentLeadName = '';
let allLogs = [];
let editingLogId = null;
let currentUser = null;

export function setLeadLogsUser(user) {
    currentUser = user;
}

// ──────────────────────────────────────────────
// Open / Close overlay
// ──────────────────────────────────────────────
export function openLeadLogsOverlay(leadId, leadName) {
    currentLeadId = leadId;
    currentLeadName = leadName;
    editingLogId = null;

    const overlay = document.getElementById('leadLogsOverlay');
    if (!overlay) return;

    document.getElementById('logsLeadTitle').textContent = `Loglar — ${leadName}`;
    document.getElementById('logSearch').value = '';
    resetLogForm();
    overlay.classList.add('active');
    loadLogs();
}

function closeLeadLogsOverlay() {
    const overlay = document.getElementById('leadLogsOverlay');
    if (overlay) overlay.classList.remove('active');
    currentLeadId = null;
    allLogs = [];
    editingLogId = null;
}

// ──────────────────────────────────────────────
// Firestore Helpers
// ──────────────────────────────────────────────
function logsColRef(leadId) {
    return collection(db, 'leads', leadId, 'logs');
}

let lastLogDoc = null;
let hasMoreLogs = true;
let isLoadingLogs = false;

async function loadLogs(isLoadMore = false) {
    if (!currentLeadId) return;
    if (isLoadingLogs) return;
    if (!hasMoreLogs && isLoadMore) return;

    const listEl = document.getElementById('logsList');
    if (!isLoadMore) {
        listEl.innerHTML = '<div class="logs-loading"><div class="loading-spinner" style="width:28px;height:28px;border-width:2px;"></div></div>';
        allLogs = [];
        lastLogDoc = null;
        hasMoreLogs = true;
    } else {
        // Append loading indicator at the bottom if not already there
        if (!document.getElementById('logsLoadMoreSpinner')) {
            const spinner = document.createElement('div');
            spinner.id = 'logsLoadMoreSpinner';
            spinner.innerHTML = '<div class="loading-spinner" style="width:20px;height:20px;border-width:2px;margin:10px auto;"></div>';
            listEl.appendChild(spinner);
        }
    }

    isLoadingLogs = true;

    try {
        let q;
        const { limit, startAfter } = await import("https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js");
        if (lastLogDoc) {
            q = query(logsColRef(currentLeadId), orderBy('createdAt', 'desc'), startAfter(lastLogDoc), limit(25));
        } else {
            q = query(logsColRef(currentLeadId), orderBy('createdAt', 'desc'), limit(25));
        }
        
        const snap = await getDocs(q);
        
        if (snap.empty) {
            hasMoreLogs = false;
        } else {
            lastLogDoc = snap.docs[snap.docs.length - 1];
            const newLogs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            allLogs = [...allLogs, ...newLogs];
            hasMoreLogs = snap.docs.length === 25;
        }
        
        // Remove search term if user is loading more via pagination to avoid confusion
        // Or simply re-apply search term if it exists. 
        // Best is to just render all logs if no search term.
        const searchInput = document.getElementById('logSearch');
        if (searchInput && searchInput.value.trim()) {
            searchLogs(searchInput.value);
        } else {
            renderLogs(allLogs);
        }
        
    } catch (err) {
        console.error('[LeadLogs] Load error:', err);
        if (!isLoadMore) {
            listEl.innerHTML = '<p style="color:#ef4444;padding:20px;text-align:center;">Loglar yüklenirken hata oluştu.</p>';
        }
    } finally {
        isLoadingLogs = false;
        const spinner = document.getElementById('logsLoadMoreSpinner');
        if (spinner) spinner.remove();
    }
}

async function saveLog() {
    if (!currentLeadId) return;

    const type = document.getElementById('logType').value;
    const note = document.getElementById('logNote').value.trim();
    const dateVal = document.getElementById('logDate').value;

    if (!note) { showToast('Lütfen bir not/özet girin.', 'warning'); return; }
    if (!dateVal) { showToast('Lütfen tarih ve saat seçin.', 'warning'); return; }

    const saveBtn = document.getElementById('saveLogBtn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Kaydediliyor...';

    try {
        const data = {
            type,
            note,
            logDate: dateVal,
            updatedAt: serverTimestamp(),
            createdByName: currentUser?.displayName || currentUser?.email || 'Bilinmiyor',
            createdById: currentUser?.uid || ''
        };

        if (editingLogId) {
            await updateDoc(doc(db, 'leads', currentLeadId, 'logs', editingLogId), data);
            showToast('Log güncellendi!', 'success');
        } else {
            data.createdAt = serverTimestamp();
            await addDoc(logsColRef(currentLeadId), data);
            showToast('Log eklendi!', 'success');
        }

        editingLogId = null;
        resetLogForm();
        await loadLogs();
    } catch (err) {
        console.error('[LeadLogs] Save error:', err);
        showToast('Log kaydedilirken hata oluştu.', 'error');
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = editingLogId ? 'Güncelle' : 'Kaydet';
    }
}

async function deleteLog(logId) {
    if (!currentLeadId || !logId) return;
    if (!confirm('Bu logu silmek istediğinizden emin misiniz?')) return;
    try {
        await deleteDoc(doc(db, 'leads', currentLeadId, 'logs', logId));
        showToast('Log silindi.', 'success');
        await loadLogs();
    } catch (err) {
        console.error('[LeadLogs] Delete error:', err);
        showToast('Log silinirken hata oluştu.', 'error');
    }
}

function editLog(log) {
    editingLogId = log.id;
    document.getElementById('logType').value = log.type || 'not';
    document.getElementById('logNote').value = log.note || '';
    document.getElementById('logDate').value = log.logDate || '';

    const saveBtn = document.getElementById('saveLogBtn');
    saveBtn.textContent = 'Güncelle';

    const formTitle = document.getElementById('logFormTitle');
    if (formTitle) formTitle.textContent = 'Logu Düzenle';

    // Scroll form into view
    document.getElementById('logFormSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resetLogForm() {
    editingLogId = null;
    const form = document.getElementById('logForm');
    if (form) form.reset();

    // Set default datetime to now
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const localDT = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const logDateEl = document.getElementById('logDate');
    if (logDateEl) logDateEl.value = localDT;

    const saveBtn = document.getElementById('saveLogBtn');
    if (saveBtn) saveBtn.textContent = 'Kaydet';

    const formTitle = document.getElementById('logFormTitle');
    if (formTitle) formTitle.textContent = 'Yeni Log Ekle';
}

// ──────────────────────────────────────────────
// Rendering
// ──────────────────────────────────────────────
function renderLogs(logs) {
    const listEl = document.getElementById('logsList');
    if (!listEl) return;

    if (logs.length === 0) {
        listEl.innerHTML = `
            <div class="logs-empty">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <polyline points="14 2 14 8 20 8"></polyline>
                    <line x1="16" y1="13" x2="8" y2="13"></line>
                    <line x1="16" y1="17" x2="8" y2="17"></line>
                    <polyline points="10 9 9 9 8 9"></polyline>
                </svg>
                <p>Henüz log kaydı yok.<br><small>İlk logu yukarıdan ekleyin.</small></p>
            </div>`;
        return;
    }

    listEl.innerHTML = logs.map(log => {
        const typeInfo = getLogTypeInfo(log.type);
        const dateStr = formatLogDate(log.logDate);
        return `
        <div class="log-item" data-log-id="${log.id}">
            <div class="log-item-header">
                <div class="log-type-badge" style="background:${typeInfo.bg};color:${typeInfo.color};">
                    ${typeInfo.icon} ${typeInfo.label}
                </div>
                <div class="log-meta">
                    <span class="log-date">📅 ${dateStr}</span>
                    ${log.createdByName ? `<span class="log-author">✍️ ${escapeHtml(log.createdByName)}</span>` : ''}
                </div>
                <div class="log-actions">
                    <button class="log-action-btn edit-log-btn" data-log-id="${log.id}" title="Düzenle">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                        </svg>
                    </button>
                    <button class="log-action-btn delete-log-btn" data-log-id="${log.id}" title="Sil">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="log-note">${escapeHtml(log.note || '')}</div>
        </div>`;
    }).join('');

    // Attach edit/delete handlers
    listEl.querySelectorAll('.edit-log-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const logId = btn.dataset.logId;
            const log = allLogs.find(l => l.id === logId);
            if (log) editLog(log);
        });
    });
    listEl.querySelectorAll('.delete-log-btn').forEach(btn => {
        btn.addEventListener('click', () => deleteLog(btn.dataset.logId));
    });

    // Setup IntersectionObserver for infinite scroll
    setupLeadLogsObserver();
}

let logsObserver = null;
function setupLeadLogsObserver() {
    if (logsObserver) logsObserver.disconnect();
    
    // Only observe if there are more logs to load
    if (!hasMoreLogs || isLoadingLogs) return;
    
    const listEl = document.getElementById('logsList');
    if (!listEl) return;
    
    const logItems = listEl.querySelectorAll('.log-item');
    if (logItems.length === 0) return;
    
    const lastItem = logItems[logItems.length - 1];
    
    logsObserver = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMoreLogs && !isLoadingLogs) {
            loadLogs(true); // load more
        }
    }, { rootMargin: '100px' });
    
    logsObserver.observe(lastItem);
}

// ──────────────────────────────────────────────
// Search
// ──────────────────────────────────────────────
function searchLogs(term) {
    if (!term.trim()) {
        renderLogs(allLogs);
        return;
    }
    const t = term.toLowerCase();
    const filtered = allLogs.filter(l =>
        (l.note || '').toLowerCase().includes(t) ||
        getLogTypeInfo(l.type).label.toLowerCase().includes(t) ||
        (l.logDate || '').includes(t) ||
        (l.createdByName || '').toLowerCase().includes(t)
    );
    renderLogs(filtered);
}

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────
function getLogTypeInfo(type) {
    const map = {
        'not':            { label: 'Not',              icon: '📝', bg: '#EFF6FF', color: '#1D4ED8' },
        'gorusme':        { label: 'Görüşme',          icon: '💬', bg: '#F0FDF4', color: '#15803D' },
        'arama':          { label: 'Arama',            icon: '📞', bg: '#FFF7ED', color: '#C2410C' },
        'email':          { label: 'E-posta',          icon: '📧', bg: '#FAF5FF', color: '#7E22CE' },
        'toplanti':       { label: 'Toplantı',         icon: '🤝', bg: '#FFF1F2', color: '#BE123C' },
        'sozlesme':       { label: 'Sözleşme',         icon: '📄', bg: '#ECFDF5', color: '#065F46' },
        'diger':          { label: 'Diğer',            icon: '📌', bg: '#F8FAFC', color: '#475569' },
    };
    return map[type] || map['diger'];
}

function formatLogDate(dateStr) {
    if (!dateStr) return '-';
    try {
        const d = new Date(dateStr);
        return d.toLocaleString('tr-TR', {
            day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        });
    } catch { return dateStr; }
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.appendChild(document.createTextNode(str));
    return div.innerHTML;
}

// ──────────────────────────────────────────────
// DOM Setup (called once after DOM is ready)
// ──────────────────────────────────────────────
export function initLeadLogsOverlay() {
    // Close button
    document.getElementById('closeLeadLogs')?.addEventListener('click', closeLeadLogsOverlay);

    // Click outside backdrop to close
    document.getElementById('leadLogsOverlay')?.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeLeadLogsOverlay();
    });

    // Form submit
    document.getElementById('logForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        saveLog();
    });

    // Cancel button
    document.getElementById('cancelLogBtn')?.addEventListener('click', () => {
        resetLogForm();
    });

    // Search
    document.getElementById('logSearch')?.addEventListener('input', (e) => {
        searchLogs(e.target.value);
    });

    // Set default datetime
    resetLogForm();
}

// Expose globally for inline calls (from leads.js renderCards)
window.openLeadLogsOverlay = openLeadLogsOverlay;
