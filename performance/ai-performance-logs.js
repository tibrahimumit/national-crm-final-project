import { auth, db } from '../js/firebase-config.js';
import { initAIChat, sendChatMessage } from '../js/ai-manager.js';

function formatAIMarkdown(text) {
    if (!text) return '';
    let htmlResult = text
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/g, '<em>$1</em>')
        .replace(/### (.*?)\n/g, '<h3 style="margin-top:15px; margin-bottom:5px; color:#1e293b;">$1</h3>')
        .replace(/## (.*?)\n/g, '<h2 style="margin-top:20px; margin-bottom:10px; color:#0f172a;">$2</h2>')
        .replace(/# (.*?)\n/g, '<h1 style="margin-top:20px; margin-bottom:10px; color:#0f172a;">$1</h1>')
        .replace(/- (.*?)\n/g, '<li style="margin-left:20px; margin-bottom:4px;">$1</li>')
        .replace(/\n/g, '<br>');
    return htmlResult;
}

let currentSessionData = null;

window.openLogAIAnalysis = async function (parentId, parentName, parentType) {
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;

    modal.style.display = 'flex';
    modal.classList.add('active');

    // Reset UI
    document.getElementById('aiAnalysisTargetName').textContent = parentName;
    document.getElementById('aiAnalysisTargetType').textContent = parentType === 'org' ? 'ORGANİZASYON' : 'LEAD';
    document.getElementById('aiAnalysisLogCount').textContent = 'Analiz ediliyor...';
    
    const chatMessages = document.getElementById('aiChatMessages');
    chatMessages.innerHTML = `
        <div style="display: flex; gap: 10px; max-width: 90%;">
            <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 14px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                <b>${parentName}</b> için veriler analiz ediliyor, lütfen bekleyin...
            </div>
        </div>
    `;

    document.getElementById('aiChatInput').value = '';
    document.getElementById('aiChatInput').disabled = true;
    document.getElementById('aiChatSendBtn').disabled = true;
    renderAISuggestions([]);

    try {
        // Get logs from the global filteredLogs or currentLogs
        // Since we are in performance-logs.js, we can access filteredLogs if it's exported or just re-filter.
        // But window.currentLogs is available if we made it global (we didn't).
        // Let's assume we can get it from the DOM or we should have exported it.
        // I'll use the filteredLogs from performance-logs.js (I should export it or make it available).
        
        // For now, let's look for it in filteredLogs if performance-logs.js exports it.
        // Actually, I'll just import it or use a global. 
        // Let's assume I'll export it in performance-logs.js in the next step.
        
        const logs = (window.getFilteredLogs ? window.getFilteredLogs() : []).filter(l => l.parentId === parentId);
        
        document.getElementById('aiAnalysisLogCount').textContent = `${logs.length} adet log kaydı bulundu.`;

        currentSessionData = {
            targetName: parentName,
            targetType: parentType,
            logs: logs.map(l => ({
                date: l.date || l.createdAt,
                type: l.type || 'not',
                note: l.note || l.content || ''
            }))
        };

        const currentUser = auth.currentUser;
        await initAIChat(currentSessionData, currentUser, null, 'log_analysis');

        chatMessages.innerHTML = `
            <div style="display: flex; gap: 10px; max-width: 90%;">
                <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <span style="font-size: 14px;">🤖</span>
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                    Merhaba! <b>${parentName}</b> için son ${logs.length} görüşmeyi inceledim. Satış sürecini hızlandırmak veya bir sonraki adımı planlamak için sana nasıl yardımcı olabilirim?
                </div>
            </div>
        `;

        document.getElementById('aiChatInput').disabled = false;
        document.getElementById('aiChatSendBtn').disabled = false;
        document.getElementById('aiChatInput').focus();

        renderAISuggestions([
            "Bu firma için bir sonraki hamlem ne olmalı?",
            "Görüşmelerin genel özeti nedir?",
            "Riskli bir durum görüyor musun?",
            "Teklif aşamasına nasıl geçebilirim?"
        ]);

    } catch (error) {
        console.error("AI Init Error:", error);
        chatMessages.innerHTML += `<div style="color:red; font-size:12px; margin-top:10px;">Analiz başlatılırken bir hata oluştu.</div>`;
    }
};

window.sendAIMessage = async function (forceText = null) {
    const input = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiChatSendBtn');
    const text = forceText !== null ? forceText : input.value.trim();
    if (!text) return;

    if (forceText === null) input.value = '';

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
        const responseData = await sendChatMessage(text);
        document.getElementById(typingId).remove();

        const formattedMessage = formatAIMarkdown(responseData.content);

        chatMessages.innerHTML += `
            <div style="display: flex; gap: 10px; max-width: 90%; margin-top: 10px;">
                <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <span style="font-size: 14px;">🤖</span>
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                    ${formattedMessage}
                </div>
            </div>
        `;
        
        if (responseData.suggestions && Array.isArray(responseData.suggestions)) {
            renderAISuggestions(responseData.suggestions);
        }

    } catch (error) {
        console.error("AI Chat Error:", error);
        document.getElementById(typingId)?.remove();
        chatMessages.innerHTML += `<div style="color:red; font-size:12px; margin-top:10px;">Hata oluştu.</div>`;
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
        <button onclick="window.sendAIMessage('${q.replace(/'/g, "\\'")}')" class="ai-quick-reply" style="padding: 6px 12px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 16px; font-size: 11px; color: #475569; cursor: pointer; transition: all 0.2s; text-align: left;">
            ✨ ${q}
        </button>
    `).join('');
}

document.getElementById('aiAnalysisModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'aiAnalysisModal') {
        const modal = document.getElementById('aiAnalysisModal');
        modal.classList.add('ai-modal-closing');
        setTimeout(() => {
            modal.classList.remove('active');
            modal.classList.remove('ai-modal-closing');
            modal.style.display = 'none';
        }, 300);
    }
});

document.getElementById('closeAiModal')?.addEventListener('click', async () => {
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;
    modal.classList.add('ai-modal-closing');
    await new Promise(resolve => setTimeout(resolve, 300));
    modal.classList.remove('active');
    modal.classList.remove('ai-modal-closing');
    modal.style.display = 'none';
});

window.restoreAiModal = function() {
    const modal = document.getElementById('aiAnalysisModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
};
