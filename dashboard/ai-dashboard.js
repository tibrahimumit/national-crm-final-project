import { auth, db } from '../js/firebase-config.js';
import { initAIChat, sendChatMessage } from '../js/ai-manager.js';
import { collection, query, orderBy, limit, getDocs } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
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

let currentAIChatOrgId = null;
let currentAILogs = [];

const initialAIQuestions = [
    "Bu organizatörle iletişimimi güçlendirmek için ne yapabilirim?",
    "Genel performansına bakılırsa satış stratejisi ne olmalı?",
    "En son görüşmede ne konuşulmuş? Özetler misin?",
    "Bu müşteriye ne tarz bir yaklaşım sergilemeliyim?",
    "Aktivitelerine göre bu organizatör ne kadar aktif?",
    "Hangi konularda destek sunabiliriz?",
    "Bu organizatörü canlandırmak için bir kampanya önerebilir misin?",
    "Buna benzer başka organizatörlerimiz var mı, nasıl yönetiyoruz?",
    "Sence bu müşterinin potansiyeli nedir?",
    "Bu müşteriyle bir sonraki adımı ne olarak atmalıyım?",
    "Bana bu organizatör için kısa bir e-posta taslağı yazar mısın?",
    "Mevcut duruma göre memnuniyetini artıracak bir hamle ne olabilir?",
    "Hangi hizmetleri çapraz satış (cross-sell) ile önerebilirim?",
    "Bu organizatörü aradığımda konuya nasıl girmeliyim?",
    "National CRM temsilcisiyle iletişimi nasıl olmalı?"
];

window.openAIAnalysis = async function (orgId) {
    console.log("AI Analysis triggered for ID:", orgId);
    if (!orgId) {
        console.error("AI Analysis Error: No ID provided.");
        return;
    }
    currentAIChatOrgId = orgId;
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) {
        console.error("AI Analysis Error: Modal not found in DOM.");
        return;
    }
    // Removed modal opening from here to show it AFTER data is fetched

    // Reset inputs
    const chatMessages = document.getElementById('aiChatMessages');
    const input = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiChatSendBtn');
    
    // Reset visibility
    const contextBox = document.getElementById('aiLeadContextBox');
    const perfStatsBar = document.getElementById('aiPerfStatsBar');
    if (contextBox) contextBox.style.display = 'flex';
    if (perfStatsBar) perfStatsBar.style.display = 'none';

    // UI Reset
    chatMessages.innerHTML = `
        <div style="display: flex; gap: 10px; max-width: 90%;">
            <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 14px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                Veriler toplanıyor, lütfen bekleyin...
            </div>
        </div>
    `;
    input.value = '';
    input.disabled = true;
    sendBtn.disabled = true;
    renderAISuggestions([]);

    try {
        let orgData = window.allOrganizations?.find(o => o.id === orgId);
        if (!orgData && window.currentOrganization && window.currentOrganization.id === orgId) {
            orgData = window.currentOrganization;
        }
        if(!orgData) throw new Error("Organization not found locally.");

        // Update top info
        document.getElementById('aiLeadCompanyName').textContent = orgData.companyName || 'Bilinmiyor';
        
        const statusSpan = document.getElementById('aiLeadStatus');
        statusSpan.textContent = orgData.status === 'active' ? 'Aktif' : (orgData.status === 'inactive' ? 'Pasif' : orgData.status);
        statusSpan.className = 'status-capsule ' + orgData.status;

        document.getElementById('aiLeadManager').textContent = orgData.representativeName || '-';
        document.getElementById('aiLeadPhone').textContent = orgData.phone || '-';
        document.getElementById('aiLeadLocation').textContent = (orgData.cityName || '') + ' / ' + (orgData.districtName || '');
        document.getElementById('aiLeadSource').textContent = orgData.nationalRepName || '-'; // Reusing source span for national rep

        const descSpan = document.getElementById('aiLeadDescription');
        if (orgData.aboutFirm) {
            descSpan.textContent = orgData.aboutFirm;
            document.getElementById('aiLeadDescriptionBox').style.display = 'block';
        } else {
            document.getElementById('aiLeadDescriptionBox').style.display = 'none';
        }

        document.getElementById('aiLeadRejectionBox').style.display = 'none';

        // Prepare context
        const currentUser = auth.currentUser;
        
        let orgMetrics = null;
        if(window.orgMetricsCache) {
            orgMetrics = window.orgMetricsCache;
        }

        const { data: contextData, logs } = await initAIChat(orgData, currentUser, orgMetrics, 'organization');
        currentAILogs = logs;

        // Render logs
        const logsList = document.getElementById('aiLeadLogsList');
        if (logs.length === 0) {
            logsList.innerHTML = '<div style="font-size: 11px; color: #94a3b8; padding: 5px;">Aktivite kaydı bulunmuyor.</div>';
        } else {
            logsList.innerHTML = logs.map(log => `
                <div style="font-size: 11px; padding: 6px 8px; background: white; border: 1px solid #e2e8f0; border-radius: 6px;">
                    <div style="color: #64748b; font-size: 10px; margin-bottom: 3px; display:flex; justify-content:space-between;">
                        <span>${log.logDate || 'Tarih Yok'}</span>
                        <span style="font-weight:bold;">${log.type?.toUpperCase()}</span>
                    </div>
                    <div style="color: #334155;">${log.note}</div>
                </div>
            `).join('');
        }

        chatMessages.innerHTML = `
            <div style="display: flex; gap: 10px; max-width: 90%;">
                <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <span style="font-size: 14px;">🤖</span>
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                    Merhaba ${currentUser?.displayName ? currentUser.displayName.split(' ')[0] : ''}! Ben AI Müşteri İlişkileri Asistanı. <b>${orgData.companyName}</b> ile ilgili geçmiş aktiviteleri ve istatistikleri inceledim. Sana nasıl yardımcı olabilirim?
                </div>
            </div>
        `;

        input.disabled = false;
        sendBtn.disabled = false;
        input.placeholder = "Mesajınızı yazın...";
        input.focus();

        const randomQs = initialAIQuestions.sort(() => 0.5 - Math.random()).slice(0, 5);
        renderAISuggestions(randomQs);

        // Fetch tamamlandıktan sonra modalı aç
        modal.style.removeProperty('display');
        modal.style.setProperty('display', 'flex', 'important');
        modal.style.setProperty('visibility', 'visible', 'important');
        modal.style.setProperty('opacity', '1', 'important');
        modal.style.setProperty('pointer-events', 'all', 'important');
        modal.style.setProperty('z-index', '999999', 'important');
        modal.classList.add('active');

    } catch (error) {
        console.error("AI Init Error:", error);
        chatMessages.innerHTML += `
            <div style="color: #ef4444; font-size: 12px; margin-top: 10px;">Yapay zeka asistanı başlatılamadı. Lütfen tekrar deneyin.</div>
        `;
    }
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
    
    // Clear suggestions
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
            <div style="color: #ef4444; font-size: 12px; margin-top: 10px;">Bir hata oluştu, yanıt alınamadı. Lütfen tekrar deneyin.</div>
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

// Global Event Delegation for AI Assistant Buttons
document.addEventListener('click', (e) => {
    const trigger = e.target.closest('.ai-assistant-trigger');
    if (trigger) {
        e.preventDefault();
        e.stopPropagation();
        const orgId = trigger.getAttribute('data-org-id');
        if (orgId && window.openAIAnalysis) {
            window.openAIAnalysis(orgId);
        }
    }
});

async function closeAIAnalysisModal() {
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;
    
    modal.classList.add('ai-modal-closing');
    
    // Wait for animation to finish
    await new Promise(resolve => setTimeout(resolve, 300));
    
    modal.classList.remove('active');
    modal.classList.remove('ai-modal-closing');
    modal.style.setProperty('display', 'none', 'important');
    document.getElementById('aiAnalysisModalContent')?.classList.remove('ai-sidebar-full');
}

document.getElementById('closeAiModal')?.addEventListener('click', closeAIAnalysisModal);

// Close AI Analysis Modal on backdrop click
document.getElementById('aiAnalysisModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'aiAnalysisModal') {
        closeAIAnalysisModal();
    }
});

document.getElementById('toggleAiFullscreen')?.addEventListener('click', () => {
    const content = document.getElementById('aiAnalysisModalContent');
    if (content) {
        content.classList.toggle('ai-sidebar-full');
    }
});
