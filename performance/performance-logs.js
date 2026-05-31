import { db, auth } from '../js/firebase-config.js';
import { collection, getDocs, query, orderBy, limit, doc, getDoc, updateDoc, deleteDoc } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { logout } from '../js/auth.js';
import { initNotificationsBadge, addNotification } from '../js/notifications.js';
import { showToast } from '../js/ui-utils.js';

// State
let currentTab = 'org';
let currentLogs = []; // Stores combined list of logs based on tab
let filteredLogs = []; // Logs after search/filter
let selectedLogIds = new Set();
let openAccordionIds = new Set(); // Track which accordions (parents) are expanded
let loadAllEnabled = false;

// URL params
const urlParams = new URLSearchParams(window.location.search);
const filterRepId = urlParams.get('repId') || '';
const filterRepName = decodeURIComponent(urlParams.get('repName') || '');

export async function initPerformanceLogs() {
    if (filterRepName) {
        document.title = `${filterRepName} — Log Detayları | National CRM`;
        const titleEl = document.getElementById('pageTitle');
        if (titleEl) titleEl.textContent = `👤 ${filterRepName}`;
        const breadName = document.getElementById('breadcrumbName');
        if (breadName) breadName.textContent = filterRepName;
    }

    onAuthStateChanged(auth, user => {
        if (!user) { window.location.href = '/'; return; }
        const userNameEl = document.getElementById('sidebarUserName');
        if(userNameEl) userNameEl.textContent = user.displayName || user.email;
        const userAvatarEl = document.getElementById('sidebarUserAvatar');
        if(userAvatarEl) userAvatarEl.textContent = (user.displayName || user.email).charAt(0).toUpperCase();
        initNotificationsBadge(user);
        loadLogs('org');
    });

    setupEventListeners();
}

let renderLogLimit = 25;
let parentFetchLimit = 25;

let isSelectMode = false;

function setupEventListeners() {
    // Tabs
    document.getElementById('tabOrgBtn')?.addEventListener('click', () => switchTab('org'));
    document.getElementById('tabLeadBtn')?.addEventListener('click', () => switchTab('lead'));

    // Filters
    document.getElementById('filterSearch')?.addEventListener('input', applyFilters);
    document.getElementById('filterType')?.addEventListener('change', applyFilters);
    document.getElementById('filterDateStart')?.addEventListener('change', applyFilters);
    document.getElementById('filterDateEnd')?.addEventListener('change', applyFilters);

    document.getElementById('clearSearchBtn')?.addEventListener('click', () => {
        document.getElementById('filterSearch').value = '';
        applyFilters();
    });

    document.getElementById('clearFiltersBtn')?.addEventListener('click', () => {
        document.getElementById('filterSearch').value = '';
        document.getElementById('filterType').value = 'all';
        document.getElementById('filterDateStart').value = '';
        document.getElementById('filterDateEnd').value = '';
        applyFilters();
    });

    // Load All Toggle
    const loadAllToggle = document.getElementById('toggleLoadAll');
    if (loadAllToggle) {
        // Tarayıcı önbelleğinden kalan durumu temizle
        loadAllToggle.checked = false;
        loadAllEnabled = false;
        
        loadAllToggle.addEventListener('change', async (e) => {
            loadAllEnabled = e.target.checked;
            const thumb = document.getElementById('loadAllThumb');
            const track = document.getElementById('loadAllTrack');
            if (thumb && track) {
                if (loadAllEnabled) {
                    thumb.style.left = '15px';
                    track.style.background = '#10B981'; // green
                } else {
                    thumb.style.left = '2px';
                    track.style.background = '#d1d5db'; // gray
                }
            }
            // Tüm organizasyonların loglarını yükle
            await fetchLogsForVisibleParents();
        });
    }

    // Select Mode Toggle
    document.getElementById('selectModeBtn')?.addEventListener('click', () => {
        isSelectMode = !isSelectMode;
        document.getElementById('selectModeBtn').style.background = isSelectMode ? '#E5E7EB' : '#F3F4F6';
        document.getElementById('selectionActions').style.display = isSelectMode ? 'flex' : 'none';
        
        // Show/hide all checkboxes
        const checkboxes = document.querySelectorAll('.parent-chk, .log-chk');
        checkboxes.forEach(chk => {
            chk.style.display = isSelectMode ? 'inline-block' : 'none';
        });

        if (!isSelectMode) {
            document.querySelectorAll('.parent-chk, .log-chk').forEach(c => c.checked = false);
            selectedLogIds.clear();
            updateSelectionCount();
        }
    });

    // Select All Logs Button
    document.getElementById('selectAllLogsBtn')?.addEventListener('click', () => {
        const checkboxes = document.querySelectorAll('.log-chk');
        const allChecked = Array.from(checkboxes).every(c => c.checked);
        
        checkboxes.forEach(chk => {
            chk.checked = !allChecked;
            if (!allChecked) selectedLogIds.add(chk.dataset.id);
            else selectedLogIds.delete(chk.dataset.id);
        });
        
        document.querySelectorAll('.parent-chk').forEach(p => p.checked = !allChecked);
        updateSelectionCount();
    });

    // Export Dropdown
    const downloadBtn = document.getElementById('downloadLogsBtn');
    const exportDropdown = document.getElementById('exportDropdown');
    if (downloadBtn && exportDropdown) {
        downloadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            exportDropdown.style.display = exportDropdown.style.display === 'none' ? 'block' : 'none';
        });
        document.addEventListener('click', () => {
            exportDropdown.style.display = 'none';
        });
    }

    document.querySelectorAll('.export-option').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const format = e.currentTarget.dataset.format;
            if (format === 'xlsx') exportLogs('excel');
            else if (format === 'json') exportLogs('json');
        });
    });

    // IntersectionObserver ile scroll pagination
    const observer = new IntersectionObserver((entries) => {
        if (loadAllEnabled) return;
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                renderLogLimit += 25;
                if (renderLogLimit > currentLogs.length && parentFetchLimit < allParentDocs.length) {
                    parentFetchLimit += 25;
                    fetchLogsForVisibleParents();
                } else {
                    applyFilters();
                }
            }
        });
    }, { rootMargin: '150px' });

    const trigger = document.getElementById('loadMoreTrigger');
    if (trigger) {
        observer.observe(trigger);
    }

    // Modal Save Buttons
    document.getElementById('saveEditLogBtn')?.addEventListener('click', async () => {
        if (!currentEditingLog) return;
        const note = document.getElementById('editLogNote').value;
        const type = document.getElementById('editLogType').value;
        const btn = document.getElementById('saveEditLogBtn');
        btn.disabled = true;
        btn.textContent = 'Kaydediliyor...';
        
        try {
            const { parentId, logId, parentType } = currentEditingLog;
            const path = parentType === 'org' ? 'activities' : 'leads';
            const subPath = parentType === 'org' ? 'items' : 'logs';
            const logRef = doc(db, path, parentId, subPath, logId);
            
            const updateData = parentType === 'org' ? { note: note, type: type } : { content: note, type: type };
            await updateDoc(logRef, updateData);
            
            // Update local state for instant feedback
            const logIndex = currentLogs.findIndex(l => l.logId === logId);
            if (logIndex !== -1) {
                currentLogs[logIndex] = { ...currentLogs[logIndex], ...updateData };
            }
            
            showToast('Log başarıyla güncellendi.', 'success');
            document.getElementById('editLogModal').classList.remove('active');
            applyFilters(); // Re-filter and re-render
        } catch (err) {
            console.error(err);
            showToast('Güncelleme başarısız.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Değişiklikleri Kaydet';
        }
    });

    document.getElementById('saveNotifBtn')?.addEventListener('click', async () => {
        const title = document.getElementById('notifTitle').value;
        const desc = document.getElementById('notifDesc').value;
        const date = document.getElementById('notifDate').value;
        const priority = document.getElementById('notifPriority').value;
        const btn = document.getElementById('saveNotifBtn');

        if (!title) {
            showToast('Lütfen bir başlık girin.', 'error');
            return;
        }

        btn.disabled = true;
        btn.textContent = 'Oluşturuluyor...';

        try {
            await addNotification({
                title: title,
                description: desc,
                date: date ? new Date(date) : new Date(),
                priority: priority,
                type: 'reminder',
                organizationId: currentNotificationLog ? currentNotificationLog.parentId : null,
                organizationName: currentNotificationLog ? currentNotificationLog.parentName : null
            });

            showToast('Bildirim başarıyla oluşturuldu.', 'success');
            document.getElementById('notificationModal').classList.remove('active');
        } catch (err) {
            console.error(err);
            showToast('Bildirim oluşturulamadı.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Bildirimi Oluştur';
        }
    });
}

async function switchTab(tab) {
    currentTab = tab;
    document.getElementById('tabOrgBtn').classList.toggle('active', tab === 'org');
    document.getElementById('tabLeadBtn').classList.toggle('active', tab === 'lead');
    
    selectedLogIds.clear();
    openAccordionIds.clear();
    updateSelectionCount();
    
    // reset select mode if active
    if (isSelectMode) {
        document.getElementById('selectModeBtn').click(); // Turn off select mode
    }
    
    await loadLogs(tab);
}

let allParentDocs = []; // Tüm organizasyon veya lead'leri tutar
let loadedLogsCache = new Map(); // id -> log dizisi

async function loadLogs(tab) {
    const container = document.getElementById('logsContainer');
    container.innerHTML = '<div style="display:flex; justify-content:center; padding:40px;"><div class="loading-spinner"></div></div>';
    
    allParentDocs = [];
    loadedLogsCache.clear();
    currentLogs = [];
    renderLogLimit = 25;
    parentFetchLimit = 25;
    
    try {
        if (tab === 'org') {
            const orgsSnap = await getDocs(collection(db, 'organizations'));
            let orgs = orgsSnap.docs.map(d => ({ id: d.id, parentType: 'org', name: d.data().companyName || 'İsimsiz', ...d.data() }));
            if (filterRepId || filterRepName) {
                orgs = orgs.filter(o => (filterRepId && o.representativeId === filterRepId) || (filterRepName && (o.representativeName || '').trim() === filterRepName.trim()));
            }
            allParentDocs = orgs;
        } else {
            const leadsSnap = await getDocs(collection(db, 'leads'));
            let leads = leadsSnap.docs.map(d => ({ id: d.id, parentType: 'lead', name: d.data().websiteData?.companyName || 'İsimsiz Lead', ...d.data() }));
            if (filterRepId || filterRepName) {
                leads = leads.filter(l => (filterRepId && l.representativeId === filterRepId) || (filterRepName && (l.representativeName || '').trim() === filterRepName.trim()));
            }
            allParentDocs = leads;
        }
        
        await fetchLogsForVisibleParents();
    } catch(err) {
        console.error(err);
        container.innerHTML = '<p class="error">Yüklenirken hata oluştu.</p>';
    }
}

async function fetchLogsForVisibleParents() {
    const parentsToLoad = loadAllEnabled ? allParentDocs : allParentDocs.slice(0, parentFetchLimit);
    
    const promises = parentsToLoad.map(async (parent) => {
        if (loadedLogsCache.has(parent.id)) return; // Zaten yüklüyse geç
        
        try {
            const collectionName = parent.parentType === 'org' ? 'activities' : 'leads';
            const subCollection = parent.parentType === 'org' ? 'items' : 'logs';
            const dateField = parent.parentType === 'org' ? 'date' : 'createdAt';
            
            const q = query(collection(db, collectionName, parent.id, subCollection), orderBy(dateField, 'desc'));
            const snap = await getDocs(q);
            
            const logs = snap.docs.map(d => ({ 
                id: d.id, 
                logId: d.id, 
                parentId: parent.id, 
                parentType: parent.parentType, 
                parentName: parent.name, 
                ...d.data() 
            }));
            
            loadedLogsCache.set(parent.id, logs);
        } catch(e) {
            console.error(e);
            loadedLogsCache.set(parent.id, []);
        }
    });
    
    await Promise.all(promises);
    
    // Yüklenen tüm logları birleştir
    currentLogs = [];
    for (const parent of parentsToLoad) {
        const logs = loadedLogsCache.get(parent.id) || [];
        currentLogs.push(...logs);
    }
    
    // Sort all logs by date descending
    currentLogs.sort((a,b) => {
        const d1 = new Date(a.date || a.createdAt || 0).getTime();
        const d2 = new Date(b.date || b.createdAt || 0).getTime();
        return d2 - d1;
    });
    
    applyFilters();
}

function applyFilters() {
    const q = (document.getElementById('filterSearch')?.value || '').toLowerCase();
    const type = document.getElementById('filterType')?.value || 'all';
    const start = document.getElementById('filterDateStart')?.value;
    const end = document.getElementById('filterDateEnd')?.value;

    filteredLogs = currentLogs.filter(l => {
        const matchQ = !q || (l.parentName || '').toLowerCase().includes(q) || (l.note || l.content || '').toLowerCase().includes(q);
        const matchType = type === 'all' || l.type === type;
        
        let matchDate = true;
        if (start || end) {
            const lDate = new Date(l.date || l.createdAt || 0);
            if (start && lDate < new Date(start)) matchDate = false;
            if (end) {
                const endDate = new Date(end);
                endDate.setHours(23,59,59,999);
                if (lDate > endDate) matchDate = false;
            }
        }
        return matchQ && matchType && matchDate;
    });

    renderLogs();
}

function renderLogs() {
    const container = document.getElementById('logsContainer');
    const trigger = document.getElementById('loadMoreTrigger');
    const resultsCountEl = document.getElementById('resultsCount');
    
    let hasMoreLogsToFetch = parentFetchLimit < allParentDocs.length;
    let hasMoreLogsToRender = renderLogLimit < filteredLogs.length;
    
    let logsToRender = loadAllEnabled ? filteredLogs : filteredLogs.slice(0, renderLogLimit);

    if (resultsCountEl) {
        if (loadAllEnabled || !hasMoreLogsToRender) {
            resultsCountEl.textContent = filteredLogs.length;
        } else {
            resultsCountEl.textContent = renderLogLimit + '+';
        }
    }
    
    if (filteredLogs.length === 0) {
        // Her halükarda veriyi bulamadıysa empty state göster
        container.innerHTML = '<p class="empty-state">Log bulunamadı.</p>';
        if (trigger) trigger.style.display = 'none';
        
        // Arka planda daha fazla veri varsa otomatik çekmeye devam et
        if (hasMoreLogsToFetch && !loadAllEnabled) {
            parentFetchLimit += 25;
            fetchLogsForVisibleParents();
        }
        return;
    }
    
    // 1. Grupla (sadece render edilecek logları)
    const groupedMap = new Map();
    logsToRender.forEach(log => {
        if (!groupedMap.has(log.parentId)) {
            groupedMap.set(log.parentId, {
                name: log.parentName,
                type: log.parentType,
                logs: []
            });
        }
        groupedMap.get(log.parentId).logs.push(log);
    });
    
    // Map'i diziye çevir
    const groupsToRender = Array.from(groupedMap.entries());
    
    if (trigger) {
        // Kullanıcının isteği: Sadece 25'den fazla varsa ve daha yüklenecek log varsa spinner çıksın.
        // Eğer filtrelenmiş log sayısı 25'ten az ise (hasMoreLogsToRender = false), gizle.
        trigger.style.display = (loadAllEnabled || !hasMoreLogsToRender) ? 'none' : 'block';
    }
    
    const checkboxStyle = isSelectMode ? 'display: inline-block;' : 'display: none;';
    
    let html = '';
    for(const [parentId, data] of groupsToRender) {
        const isOpen = openAccordionIds.has(parentId) ? 'open' : '';
        html += `
        <div class="acc-group ${isOpen}">
            <div class="acc-group-header" onclick="window.toggleAccordion(this, '${parentId}')">
                <div style="display:flex;align-items:center;gap:10px;">
                    <input type="checkbox" class="parent-chk" data-parent="${parentId}" onclick="event.stopPropagation(); toggleParentLogs(this)" style="${checkboxStyle}">
                    <div style="font-weight:600;color:#1e293b;">${data.name}</div>
                </div>
                <div style="display:flex;align-items:center;gap:10px;">
                    <button class="ai-btn-header" onclick="event.stopPropagation(); window.openLogAIAnalysis('${parentId}', '${data.name}', '${currentTab}')">
                        <span>✨</span> AI Analiz
                    </button>
                    <span style="font-size:12px;color:#64748b;background:#f1f5f9;padding:2px 8px;border-radius:12px;">${data.logs.length} log</span>
                    <svg class="acc-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </div>
            </div>
            <div class="acc-body">
                ${data.logs.map(log => {
                    const isChecked = selectedLogIds.has(log.logId) ? 'checked' : '';
                    const typeInfo = getLogTypeInfo(log.type);
                    return `
                    <div class="log-card">
                        <div class="log-card-header">
                            <div style="display:flex;align-items:center;gap:10px;">
                                <input type="checkbox" class="log-chk log-chk-${parentId}" data-id="${log.logId}" data-parent="${parentId}" ${isChecked} onchange="toggleLogSelection('${log.logId}', this)" style="${checkboxStyle}">
                                <span style="font-size:12px;font-weight:600;background:${typeInfo.bg};color:${typeInfo.color};padding:4px 8px;border-radius:6px;display:flex;align-items:center;gap:4px;">
                                    <span>${typeInfo.icon}</span> ${typeInfo.label}
                                </span>
                                <span style="font-size:12px;color:#64748b;">${formatDate(log.date || log.createdAt)}</span>
                            </div>
                            <div class="log-actions-bar">
                                <button class="log-action-btn notify" title="Bildirim Oluştur" onclick="createNotification('${log.logId}')">🔔</button>
                                <button class="log-action-btn edit" title="Düzenle" onclick="editLog('${log.logId}')">✏️</button>
                                <button class="log-action-btn delete" title="Sil" onclick="deleteLog('${log.parentId}', '${log.logId}', '${log.parentType}')">🗑️</button>
                            </div>
                        </div>
                        <div style="font-size:13px;color:#334155;line-height:1.5;margin-left:26px;">${log.note || log.content || '-'}</div>
                    </div>
                    `;
                }).join('')}
            </div>
        </div>
        `;
    }
    
    container.innerHTML = html;
}

window.toggleAccordion = (headerEl, parentId) => {
    const group = headerEl.parentElement;
    const isOpening = !group.classList.contains('open');

    if (isOpening) {
        // Close all others in DOM
        document.querySelectorAll('.acc-group.open').forEach(el => {
            el.classList.remove('open');
        });
        // Clear state and add new
        openAccordionIds.clear();
        openAccordionIds.add(parentId);
        group.classList.add('open');
        
        // Focus effect: scroll into view
        setTimeout(() => {
            group.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 300);
    } else {
        group.classList.remove('open');
        openAccordionIds.delete(parentId);
    }
};

window.toggleLogSelection = (id, el) => {
    if (el.checked) selectedLogIds.add(id);
    else selectedLogIds.delete(id);
    updateSelectionCount();
};

window.toggleParentLogs = (el) => {
    const parentId = el.dataset.parent;
    const checked = el.checked;
    const chks = document.querySelectorAll(`.log-chk-${parentId}`);
    chks.forEach(chk => {
        chk.checked = checked;
        if(checked) selectedLogIds.add(chk.dataset.id);
        else selectedLogIds.delete(chk.dataset.id);
    });
    updateSelectionCount();
};

function updateSelectionCount() {
    const count = selectedLogIds.size;
    const selectionCountEl = document.getElementById('selectionCount');
    if (selectionCountEl) {
        selectionCountEl.textContent = `${count} seçili`;
    }
    const deleteBtn = document.getElementById('deleteSelectedBtn');
    if (deleteBtn) {
        deleteBtn.style.display = count > 0 ? 'inline-flex' : 'none';
    }
}

function formatDate(v) {
    if(!v) return '-';
    let d = v.seconds ? new Date(v.seconds*1000) : new Date(v);
    return d.toLocaleString('tr-TR', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' });
}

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

// ── EXPORT ──
function exportLogs(format) {
    if (selectedLogIds.size === 0) {
        showToast('Dışa aktarmak için log seçin.', 'error');
        return;
    }
    
    const selectedData = filteredLogs.filter(l => selectedLogIds.has(l.logId)).map(l => ({
        Tip: currentTab === 'org' ? 'Organizasyon' : 'Lead',
        Firma: l.parentName,
        LogTipi: l.type,
        Tarih: formatDate(l.date || l.createdAt),
        Ekleyen: l.createdByName || l.createdBy || '-',
        Icerik: l.note || l.content || ''
    }));

    if (format === 'json') {
        const str = JSON.stringify(selectedData, null, 2);
        const blob = new Blob([str], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `loglar_${new Date().getTime()}.json`;
        a.click();
    } else {
        const ws = XLSX.utils.json_to_sheet(selectedData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Loglar");
        XLSX.writeFile(wb, `loglar_${new Date().getTime()}.xlsx`);
    }
}

// ── DELETE ──
window.deleteLog = async (parentId, logId, parentType) => {
    if(!confirm('Bu log kaydını silmek istediğinize emin misiniz?')) return;
    try {
        const path = parentType === 'org' ? 'activities' : 'leads';
        const subPath = parentType === 'org' ? 'items' : 'logs';
        await deleteDoc(doc(db, path, parentId, subPath, logId));
        
        // Update local state instantly
        currentLogs = currentLogs.filter(l => l.logId !== logId);
        showToast('Log başarıyla silindi.', 'success');
        applyFilters(); 
    } catch(err) {
        console.error(err);
        showToast('Silme işlemi başarısız.', 'error');
    }
};

document.getElementById('deleteSelectedBtn')?.addEventListener('click', async () => {
    if (selectedLogIds.size === 0) {
        showToast('Silinecek log seçiniz.', 'warning');
        return;
    }
    if(!confirm(`${selectedLogIds.size} adet logu silmek istediğinize emin misiniz?`)) return;
    
    let successCount = 0;
    try {
        const logsToDelete = filteredLogs.filter(l => selectedLogIds.has(l.logId));
        for (const l of logsToDelete) {
            const path = l.parentType === 'org' ? 'activities' : 'leads';
            const subPath = l.parentType === 'org' ? 'items' : 'logs';
            await deleteDoc(doc(db, path, l.parentId, subPath, l.logId));
            successCount++;
        }
        
        // Update local state instantly
        currentLogs = currentLogs.filter(l => !selectedLogIds.has(l.logId));
        
        showToast(`${successCount} log başarıyla silindi.`, 'success');
        selectedLogIds.clear();
        updateSelectionCount();
        applyFilters();
    } catch (err) {
        console.error(err);
        showToast('Toplu silme işleminde hata oluştu.', 'error');
    }
});

let currentEditingLog = null;
window.editLog = (logId) => {
    const log = filteredLogs.find(l => l.logId === logId);
    if (!log) return;
    
    currentEditingLog = log;
    document.getElementById('editLogNote').value = log.note || log.content || '';
    document.getElementById('editLogType').value = log.type || 'not';
    document.getElementById('editLogModal').classList.add('active');
};

let currentNotificationLog = null;
window.createNotification = (logId) => {
    const log = filteredLogs.find(l => l.logId === logId);
    if (!log) return;
    
    currentNotificationLog = log;
    document.getElementById('notifTitle').value = `${log.parentName} Hatırlatıcı`;
    document.getElementById('notifDesc').value = log.note || log.content || '';
    
    // Set default date to now + 1 hour for better UX
    const now = new Date();
    now.setHours(now.getHours() + 1);
    const dateStr = now.toISOString().slice(0, 16);
    document.getElementById('notifDate').value = dateStr;
    
    document.getElementById('notificationModal').classList.add('active');
};

window.getFilteredLogs = () => filteredLogs;
