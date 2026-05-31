import { auth, db } from '../js/firebase-config.js';
import { initAIChat, sendChatMessage } from '../js/ai-manager.js';
import { collection, getDocs, query } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

function formatAIMarkdown(text) {
    if (!text) return '';
    let htmlResult = text
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/g, '<em>$1</em>')
        .replace(/### (.*?)\n/g, '<h3 style="margin-top:15px; margin-bottom:5px; color:#1e293b;">$1</h3>')
        .replace(/## (.*?)\n/g, '<h2 style="margin-top:20px; margin-bottom:10px; color:#0f172a;">$1</h2>')
        .replace(/# (.*?)\n/g, '<h1 style="margin-top:20px; margin-bottom:10px; color:#0f172a;">$1</h1>')
        .replace(/- (.*?)\n/g, '<li style="margin-left:20px; margin-bottom:4px;">$1</li>')
        .replace(/\n/g, '<br>');
        
    htmlResult = htmlResult.replace(/(<li.*?>.*?<\/li>)(<br>)?/g, '$1');
    htmlResult = htmlResult.replace(/(<li.*?>.*?<\/li>)+/g, '<ul style="margin-top:5px; margin-bottom:15px;">$&</ul>');
    return htmlResult;
}

let currentRepData = null;
let currentRepLogs = { org: [], lead: [] };
let selectedRepLogIds = new Set();
let currentLogTab = 'org';

window.openRepAIAnalysis = async function (repId, repName) {
    repName = decodeURIComponent(repName);

    if (currentRepData && currentRepData.metrics && currentRepData.metrics.repId === repId) {
        window.restoreAiModal();
        return; // Session active, just restore
    }

    const widget = document.getElementById('minimizedAiWidget');
    if (widget) widget.style.display = 'none';

    const modal = document.getElementById('aiAnalysisModal');
    const modalContent = document.getElementById('aiAnalysisModalContent');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
        if(modalContent) modalContent.classList.add('ai-sidebar-full');
    }

    // Reset inputs
    const chatMessages = document.getElementById('aiChatMessages');
    const input = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiChatSendBtn');
    
    // Reset visibility
    const perfStatsBar = document.getElementById('aiPerfStatsBar');
    if (perfStatsBar) perfStatsBar.style.display = 'flex';

    // UI Reset
    chatMessages.innerHTML = `
        <div style="display: flex; gap: 10px; max-width: 90%;">
            <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 14px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                ${repName} için loglar toplanıyor, lütfen bekleyin...
            </div>
        </div>
    `;
    input.value = '';
    input.disabled = true;
    sendBtn.disabled = true;
    renderAISuggestions([]);

    const infoEl = document.getElementById('aiPerfStatsBar');
    if (infoEl) {
        infoEl.innerHTML = `
            <div style="display: flex; align-items: center; gap: 5px;" title="Temsilci"><span style="color:#94a3b8">👤</span> <span><strong>Temsilci:</strong> ${repName}</span></div>
        `;
    }

    document.getElementById('aiLogListContainer').innerHTML = '<div style="text-align: center; color: #94a3b8; padding: 20px; font-size: 12px;">Loglar Yükleniyor...</div>';
    selectedRepLogIds.clear();
    document.getElementById('selectAllLogsCb').checked = false;
    updateSelectedCount();

    try {
        const repMetrics = (window.currentTableData || []).find(r => r.repId === repId);
        
        currentRepData = {
            metrics: repMetrics || { repId: repId, name: repName, totalLeads: 0, wonLeads: 0, rejectedLeads: 0, donusLeads: 0, sozlesmeLeads: 0, totalOrgs: 0 },
            logs: []
        };
        currentRepData.metrics.repId = repId; // ensure it's always set
        currentRepData.metrics.name = currentRepData.metrics.name || currentRepData.metrics.repName || repName;

        if (infoEl) {
            infoEl.innerHTML = `
                <div style="display: flex; align-items: center; gap: 15px; flex-wrap: wrap; flex: 1;">
                    <div style="display: flex; align-items: center; gap: 5px;" title="Temsilci"><span style="color:#94a3b8">👤</span> <span><strong>Temsilci:</strong> ${repName}</span></div>
                    <div style="display: flex; align-items: center; gap: 5px;" title="Toplam Lead"><span style="color:#94a3b8">📊</span> <span><strong>Toplam Lead:</strong> ${currentRepData.metrics.totalLeads}</span></div>
                    <div style="display: flex; align-items: center; gap: 5px;" title="Onaylanan"><span style="color:#10b981">✅</span> <span><strong>Onaylanan:</strong> ${currentRepData.metrics.wonLeads}</span></div>
                    <div style="display: flex; align-items: center; gap: 5px;" title="Sözleşme"><span style="color:#3b82f6">📄</span> <span><strong>Sözleşme:</strong> ${currentRepData.metrics.sozlesmeLeads}</span></div>
                    <div style="display: flex; align-items: center; gap: 5px;" title="Reddedilen"><span style="color:#ef4444">❌</span> <span><strong>Reddedilen:</strong> ${currentRepData.metrics.rejectedLeads}</span></div>
                </div>
            `;
        }

        // Fetch logs directly
        const orgsSnap = await getDocs(query(collection(db, 'organizations')));
        const repOrgs = orgsSnap.docs.filter(d => {
            const data = d.data();
            return data.representativeId === repId || (data.representativeName || '').trim() === repName.trim();
        });

        const leadsSnap = await getDocs(query(collection(db, 'leads')));
        const repLeads = leadsSnap.docs.filter(d => {
            const data = d.data();
            return data.representativeId === repId || (data.representativeName || '').trim() === repName.trim();
        });

        const orgLogs = [];
        const leadLogs = [];

        // Fetch logs concurrently
        const orgLogPromises = repOrgs.map(org => getDocs(query(collection(db, 'activities', org.id, 'items')))
            .then(snap => snap.forEach(d => orgLogs.push({ id: d.id, parentName: org.data().companyName, parentType: 'org', ...d.data() })))
            .catch(e => console.error(e))
        );
        
        const leadLogPromises = repLeads.map(lead => getDocs(query(collection(db, 'leads', lead.id, 'logs')))
            .then(snap => snap.forEach(d => leadLogs.push({ id: d.id, parentName: lead.data().websiteData?.companyName, parentType: 'lead', ...d.data() })))
            .catch(e => console.error(e))
        );

        await Promise.all([...orgLogPromises, ...leadLogPromises]);

        const getTimestamp = (d) => {
            if (!d) return 0;
            if (d.seconds) return d.seconds * 1000;
            return new Date(d).getTime() || 0;
        };

        orgLogs.sort((a,b) => getTimestamp(b.date || b.createdAt) - getTimestamp(a.date || a.createdAt));
        leadLogs.sort((a,b) => getTimestamp(b.date || b.createdAt) - getTimestamp(a.date || a.createdAt));

        currentRepLogs = { org: orgLogs, lead: leadLogs };
        
        window.switchLogTab('org');

        const currentUser = auth.currentUser;
        await initAIChat(currentRepData, currentUser, null, 'rep_performance');

        chatMessages.innerHTML = `
            <div style="display: flex; gap: 10px; max-width: 90%;">
                <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <span style="font-size: 14px;">🤖</span>
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                    Merhaba! Ben AI Performans Asistanı. <b>${repName}</b> adlı temsilcinin verilerini analiz etmeye hazırım. Sağ panelden analize dahil etmemi istediğiniz görüşme loglarını seçebilirsiniz. Ne sormak istersiniz?
                </div>
            </div>
        `;

        input.disabled = false;
        sendBtn.disabled = false;
        input.placeholder = "Mesajınızı yazın...";
        input.focus();

        renderAISuggestions([
            "Genel performansını nasıl değerlendirirsin?",
            "Seçili loglardaki en büyük eksikliği nedir?",
            "Satışa dönüştürme konusunda ne önerirsin?"
        ]);

    } catch (error) {
        console.error("AI Init Error:", error);
        chatMessages.innerHTML += `
            <div style="color: #ef4444; font-size: 12px; margin-top: 10px;">Yüklenirken hata oluştu. Lütfen tekrar deneyin.</div>
        `;
    }
};

window.switchLogTab = function(tab) {
    currentLogTab = tab;
    document.getElementById('tabOrgLogsBtn').style.background = tab === 'org' ? '#6366f1' : '#e2e8f0';
    document.getElementById('tabOrgLogsBtn').style.color = tab === 'org' ? 'white' : '#475569';
    document.getElementById('tabLeadLogsBtn').style.background = tab === 'lead' ? '#6366f1' : '#e2e8f0';
    document.getElementById('tabLeadLogsBtn').style.color = tab === 'lead' ? 'white' : '#475569';
    
    renderLogList();
    updateSelectAllCheckbox();
};

function renderLogList() {
    const container = document.getElementById('aiLogListContainer');
    const logs = currentRepLogs[currentLogTab] || [];
    
    if (logs.length === 0) {
        container.innerHTML = '<div style="text-align: center; color: #94a3b8; padding: 20px; font-size: 12px;">Bu kategoride log bulunamadı.</div>';
        return;
    }
    
    container.innerHTML = logs.map(log => {
        const isChecked = selectedRepLogIds.has(log.id) ? 'checked' : '';
        const d = log.date || log.createdAt;
        const dateStr = d ? (d.seconds ? new Date(d.seconds*1000) : new Date(d)).toLocaleString('tr-TR', {day:'2-digit', month:'2-digit', year:'numeric'}) : '-';
        return `
            <div style="padding: 10px; border-bottom: 1px solid #f1f5f9; display: flex; gap: 10px; align-items: flex-start; cursor: pointer;" onclick="document.getElementById('cb-${log.id}').click()">
                <input type="checkbox" id="cb-${log.id}" value="${log.id}" ${isChecked} onclick="event.stopPropagation(); window.toggleSingleLog('${log.id}', this.checked)" style="margin-top: 2px;">
                <div style="flex: 1; overflow: hidden;">
                    <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                        <span style="font-size: 11px; font-weight: 600; color: #1e293b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 60%;">${log.parentName || 'İsimsiz'}</span>
                        <span style="font-size: 10px; color: #64748b;">${dateStr}</span>
                    </div>
                    <div style="font-size: 11px; color: #475569; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">${log.note || log.content || '-'}</div>
                </div>
            </div>
        `;
    }).join('');
}

window.toggleSingleLog = function(id, isChecked) {
    if (isChecked) selectedRepLogIds.add(id);
    else selectedRepLogIds.delete(id);
    updateSelectedCount();
    updateSelectAllCheckbox();
};

window.toggleAllLogs = function(isChecked) {
    const logs = currentRepLogs[currentLogTab] || [];
    logs.forEach(l => {
        if (isChecked) selectedRepLogIds.add(l.id);
        else selectedRepLogIds.delete(l.id);
    });
    renderLogList();
    updateSelectedCount();
};

function updateSelectAllCheckbox() {
    const logs = currentRepLogs[currentLogTab] || [];
    const cb = document.getElementById('selectAllLogsCb');
    if (logs.length === 0) {
        cb.checked = false;
        return;
    }
    const allSelected = logs.every(l => selectedRepLogIds.has(l.id));
    cb.checked = allSelected;
}

function updateSelectedCount() {
    let orgCount = 0;
    let leadCount = 0;
    
    currentRepLogs.org.forEach(l => {
        if (selectedRepLogIds.has(l.id)) orgCount++;
    });
    currentRepLogs.lead.forEach(l => {
        if (selectedRepLogIds.has(l.id)) leadCount++;
    });

    const total = orgCount + leadCount;
    
    const detailsEl = document.getElementById('aiLogSelectionDetails');
    if (detailsEl) {
        detailsEl.innerHTML = `<span style="color:#4f46e5; font-weight:600;">Org: ${orgCount} seçili</span> &nbsp;|&nbsp; <span style="color:#4f46e5; font-weight:600;">Lead: ${leadCount} seçili</span> &nbsp;|&nbsp; <strong>Toplam: ${total}</strong>`;
    }
}

window.applyQuickLogSelect = function(value, customVal) {
    const inputEl = document.getElementById('aiCustomLogInput');
    
    if (value === 'custom') {
        inputEl.style.display = 'inline-block';
        inputEl.focus();
        return;
    } else if (value !== 'custom_val') {
        inputEl.style.display = 'none';
        inputEl.value = '';
    }

    let limit = 0;
    if (value === 'custom_val') {
        limit = parseInt(customVal) || 0;
    } else if (value === 'all') {
        limit = Infinity;
    } else if (value) {
        limit = parseInt(value) || 0;
    } else {
        return; // "Seçiniz..." option
    }

    const currentTabLogs = currentRepLogs[currentLogTab] || [];
    
    // Yalnızca aktif sekmenin (Org ya da Lead) seçimlerini temizle
    currentTabLogs.forEach(l => selectedRepLogIds.delete(l.id));

    if (limit > 0) {
        // Yalnızca aktif sekmedeki logları limite kadar seç
        const toSelect = currentTabLogs.slice(0, limit);
        toSelect.forEach(l => selectedRepLogIds.add(l.id));
    }

    renderLogList();
    updateSelectAllCheckbox();
    updateSelectedCount();
};

window.sendAIMessage = async function (forceText = null) {
    const input = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiChatSendBtn');
    const text = forceText !== null ? forceText : input.value.trim();
    if (!text) return;

    if (forceText === null) {
        input.value = '';
    }

    const chatMessages = document.getElementById('aiChatMessages');
    chatMessages.innerHTML += `
        <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 10px;">
            <div style="background: #6366f1; color: white; padding: 10px 14px; border-radius: 12px 0 12px 12px; font-size: 13px; line-height: 1.5; max-width: 85%;">
                ${text}
            </div>
        </div>
    `;
    
    renderAISuggestions([]);

    const typingId = 'typing-' + Date.now();
    chatMessages.innerHTML += `
        <div id="${typingId}" style="display: flex; gap: 10px; max-width: 90%; margin-top: 10px;">
            <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 14px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #64748b; font-style: italic;">
                Düşünüyor...
            </div>
        </div>
    `;
    chatMessages.scrollTop = chatMessages.scrollHeight;

    input.disabled = true;
    sendBtn.disabled = true;

    try {
        // Update context with ONLY selected logs before sending message
        const allFetchedLogs = [...currentRepLogs.org, ...currentRepLogs.lead];
        const selectedLogsData = allFetchedLogs.filter(l => selectedRepLogIds.has(l.id));
        currentRepData.logs = selectedLogsData.map(log => {
            const d = log.date || log.createdAt;
            return {
                id: log.id,
                type: log.type || 'log',
                note: log.note || log.content || '',
                logDate: d ? (d.seconds ? new Date(d.seconds*1000) : new Date(d)).toLocaleString('tr-TR') : '',
                createdByName: log.createdByName || log.createdBy || '-'
            };
        });

        // Re-init context to inject new logs seamlessly
        await initAIChat(currentRepData, auth.currentUser, null, 'rep_performance');

        const responseData = await sendChatMessage(text);
        document.getElementById(typingId).remove();

        const formattedMessage = formatAIMarkdown(responseData.content);

        chatMessages.innerHTML += `
            <div style="display: flex; gap: 10px; max-width: 90%; margin-top: 10px;">
                <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <span style="font-size: 14px;">🤖</span>
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5; overflow-x: auto;">
                    ${formattedMessage}
                </div>
            </div>
        `;
        
        if (responseData.suggestions && Array.isArray(responseData.suggestions) && responseData.suggestions.length > 0) {
            renderAISuggestions(responseData.suggestions);
        }

    } catch (error) {
        console.error("AI Chat Error:", error);
        document.getElementById(typingId).remove();
        chatMessages.innerHTML += `
            <div style="color: #ef4444; font-size: 12px; margin-top: 10px;">Bir hata oluştu, yanıt alınamadı.</div>
        `;
    } finally {
        input.disabled = false;
        sendBtn.disabled = false;
        input.focus();
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }
};

function renderAISuggestions(suggestions) {
    const container = document.getElementById('aiDynamicSuggestions');
    if (!container) return;
    if (!suggestions || suggestions.length === 0) {
        container.style.display = 'none';
        container.innerHTML = '';
        return;
    }

    container.style.display = 'flex';
    container.innerHTML = suggestions.map(q => `
        <button onclick="window.sendAIMessage('${q.replace(/'/g, "\\'")}')" class="ai-quick-reply" style="padding: 6px 12px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 16px; font-size: 11px; color: #475569; cursor: pointer; transition: all 0.2s; white-space: normal; max-width: 100%; text-align: left; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;">
            ✨ ${q}
        </button>
    `).join('');
}

async function closeAIAnalysisModal() {
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;
    
    modal.classList.add('ai-modal-closing');
    
    // Wait for animation to finish
    await new Promise(resolve => setTimeout(resolve, 300));
    
    modal.classList.remove('active');
    modal.classList.remove('ai-modal-closing');
    modal.style.display = 'none';
    
    currentRepData = null; // Clear session
    const widget = document.getElementById('minimizedAiWidget');
    if (widget) widget.style.display = 'none';
    document.getElementById('aiAnalysisModalContent')?.classList.remove('ai-sidebar-full');
}

document.getElementById('closeAiModal')?.addEventListener('click', closeAIAnalysisModal);

document.getElementById('minimizeAiModal')?.addEventListener('click', async () => {
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;
    
    modal.classList.add('ai-modal-closing');
    await new Promise(resolve => setTimeout(resolve, 300));
    
    modal.classList.remove('active');
    modal.classList.remove('ai-modal-closing');
    modal.style.display = 'none';
    
    const widget = document.getElementById('minimizedAiWidget');
    if (widget && currentRepData && currentRepData.metrics) {
        const displayName = currentRepData.metrics.name || currentRepData.metrics.repName || 'Bilinmiyor';
        document.getElementById('minimizedAiRepName').textContent = displayName + ' Analizi';
        widget.style.display = 'flex';
    }
});

window.restoreAiModal = function() {
    const widget = document.getElementById('minimizedAiWidget');
    if (widget) widget.style.display = 'none';
    
    const modal = document.getElementById('aiAnalysisModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
};

window.closeMinimizedAi = function() {
    const widget = document.getElementById('minimizedAiWidget');
    if (widget) widget.style.display = 'none';
    currentRepData = null; // Clear session
};
