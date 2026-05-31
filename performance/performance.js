import { db, auth } from '../js/firebase-config.js';
import {
    collection,
    getDocs,
    query,
    orderBy,
    where,
    limit
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getRepresentatives } from '../users/userService.js';

// ── State ──────────────────────────────────────
let allLeads = [];
let allReps  = [];
let allOrgs  = [];

// Selection & Export
let selectionMode = false;
const selectedRepIds = new Set();
let currentTableData = [];

// Detail modal state
let dtCurrentTab  = 'org';

// ── Init ──────────────────────────────────────
export async function initPerformance(user) {
    await loadData();
    setupFilters();
    setupSelectionMode();
    setupExport();
}

// ── Data Load ────────────────────────────────
async function loadData() {
    try {
        const reps = await getRepresentatives();
        allReps = reps.map(r => ({ ...r, fullName: r.displayName || `${r.firstName} ${r.lastName}` }));

        const [leadsSnap, orgsSnap] = await Promise.all([
            getDocs(collection(db, 'leads')),
            getDocs(collection(db, 'organizations'))
        ]);

        allLeads = leadsSnap.docs.map(d => {
            const data = d.data();
            let createdAt = new Date();
            if (data.createdAt) {
                if (data.createdAt.toDate) createdAt = data.createdAt.toDate();
                else if (data.createdAt.seconds) createdAt = new Date(data.createdAt.seconds * 1000);
                else createdAt = new Date(data.createdAt);
            }
            return { id: d.id, ...data, createdAt };
        });

        allOrgs = orgsSnap.docs.map(d => ({ id: d.id, ...d.data() }));

        populateRepFilter();
        applyFilters();
    } catch (err) {
        console.error('[Performance] loadData error:', err);
    }
}

// ── Rep Filter ────────────────────────────────
function populateRepFilter() {
    const sel = document.getElementById('repFilter');
    if (!sel) return;
    while (sel.options.length > 1) sel.remove(1);
    allReps.forEach(r => {
        const o = document.createElement('option');
        o.value = r.id; o.textContent = r.fullName;
        sel.appendChild(o);
    });
}

// ── Filters ───────────────────────────────────
function setupFilters() {
    const dateFilter = document.getElementById('dateFilter');
    const repFilter  = document.getElementById('repFilter');
    const sortBy     = document.getElementById('sortBy');
    const startDate  = document.getElementById('startDate');
    const endDate    = document.getElementById('endDate');

    if (dateFilter) dateFilter.addEventListener('change', e => {
        const cr = document.getElementById('customDateRange');
        if (e.target.value === 'custom') cr.style.display = 'flex';
        else { cr.style.display = 'none'; applyFilters(); }
    });
    if (repFilter)  repFilter.addEventListener('change', applyFilters);
    if (sortBy)     sortBy.addEventListener('change', renderTableRows);
    if (startDate)  startDate.addEventListener('change', applyFilters);
    if (endDate)    endDate.addEventListener('change', applyFilters);
}

function applyFilters() {
    const dateVal     = document.getElementById('dateFilter').value;
    const repVal      = document.getElementById('repFilter').value;
    const startDateVal = document.getElementById('startDate').value;
    const endDateVal   = document.getElementById('endDate').value;
    const filtered    = filterByDateAndRep(allLeads, dateVal, repVal, startDateVal, endDateVal, 'createdAt', 'representativeId');
    calculateAndRender(filtered, repVal);
}

function filterByDateAndRep(items, dateVal, repVal, startStr, endStr, dateField, repField) {
    return items.filter(item => {
        let matchRep = true;
        if (repVal !== 'all') matchRep = item[repField] === repVal;

        let matchDate = true;
        const d = item[dateField];
        const now = new Date();
        const sod = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        if (dateVal === 'today')  matchDate = d >= sod;
        else if (dateVal === 'week')  { const s = new Date(now); s.setDate(now.getDate()-7); matchDate = d >= s; }
        else if (dateVal === 'month') matchDate = d >= new Date(now.getFullYear(), now.getMonth(), 1);
        else if (dateVal === 'custom') {
            if (startStr) { const s = new Date(startStr); matchDate = matchDate && d >= s; }
            if (endStr)   { const e = new Date(endStr); e.setHours(23,59,59); matchDate = matchDate && d <= e; }
        }
        return matchRep && matchDate;
    });
}

// ── Calculate & Render Table ──────────────────
function calculateAndRender(filteredLeads, selectedRepId) {
    const total    = filteredLeads.length;
    const won      = filteredLeads.filter(l => l.status === 'onaylandi').length;
    const red      = filteredLeads.filter(l => l.status === 'reddedildi').length;
    const donus    = filteredLeads.filter(l => l.status === 'donus_bekleniyor').length;
    const sozlesme = filteredLeads.filter(l => l.status === 'sozlesme_gonderildi').length;

    document.getElementById('kpiTotalLeads').textContent         = total;
    document.getElementById('kpiOnaylandi').textContent          = won;
    document.getElementById('kpiReddedildi').textContent         = red;
    document.getElementById('kpiDonusBekleniyor').textContent    = donus;
    document.getElementById('kpiSozlesmeGonderildi').textContent = sozlesme;
    document.getElementById('kpiConversionRate').textContent     = total > 0 ? '%' + Math.round((won/total)*100) : '%0';

    let displayReps = selectedRepId !== 'all'
        ? allReps.filter(r => r.id === selectedRepId)
        : allReps;

    currentTableData = [];
    displayReps.forEach(rep => {
        const repLeads = filteredLeads.filter(l =>
            l.representativeId === rep.id ||
            (l.representativeName && rep.fullName && l.representativeName.trim() === rep.fullName.trim())
        );
        const repOrgs = allOrgs.filter(o =>
            o.representativeName === rep.fullName ||
            (o.representativeId && o.representativeId === rep.id)
        );
        currentTableData.push({
            repId:         rep.id,
            repName:       rep.fullName,
            repEmail:      rep.email || '',
            totalLeads:    repLeads.length,
            wonLeads:      repLeads.filter(l => l.status === 'onaylandi').length,
            rejectedLeads: repLeads.filter(l => l.status === 'reddedildi').length,
            donusLeads:    repLeads.filter(l => l.status === 'donus_bekleniyor').length,
            sozlesmeLeads: repLeads.filter(l => l.status === 'sozlesme_gonderildi').length,
            totalOrgs:     repOrgs.length,
            orgNames:      repOrgs.map(o => o.companyName).join(', ')
        });
    });

    renderTableRows();
}

function renderTableRows() {
    const body = document.getElementById('performanceTableBody');
    if (!body) return;
    body.innerHTML = '';

    const sortBy = document.getElementById('sortBy')?.value || 'totalLeads';
    currentTableData.sort((a, b) => b[sortBy] - a[sortBy]);
    window.currentTableData = currentTableData;

    currentTableData.forEach(item => {
        const isSelected = selectedRepIds.has(item.repId);
        const tr = document.createElement('tr');
        if (isSelected) tr.classList.add('selected');
        const chkStyle = selectionMode ? 'table-cell' : 'none';

        tr.innerHTML = `
            <td class="checkbox-col" style="display:${chkStyle};">
                <input type="checkbox" class="row-checkbox" ${isSelected ? 'checked' : ''}>
            </td>
            <td>
                <div class="rep-name">
                    <div class="rep-avatar">${getInitials(item.repName)}</div>
                    ${item.repName}
                </div>
            </td>
            <td>${item.totalLeads}</td>
            <td><span style="color:#16a34a;font-weight:600;">${item.wonLeads}</span></td>
            <td><span style="color:#1976D2;font-weight:600;">${item.sozlesmeLeads}</span></td>
            <td><span style="color:#F57C00;font-weight:600;">${item.donusLeads}</span></td>
            <td><span style="color:#dc2626;font-weight:600;">${item.rejectedLeads}</span></td>
            <td>${item.totalOrgs}</td>
            <td>
                <div style="display: flex; gap: 5px;">
                    <button class="btn-details" onclick="window.viewRepDetails('${item.repId}', encodeURIComponent('${item.repName.replace(/'/g, "\\'")}'))">Log Detayları</button>
                    <button class="btn-details" style="background:#f3e8ff; border-color:#d8b4fe; color:#6b21a8; padding: 4px 8px;" onclick="window.openRepAIAnalysis('${item.repId}', encodeURIComponent('${item.repName.replace(/'/g, "\\'")}'))">🤖 AI</button>
                </div>
            </td>`;

        const cb = tr.querySelector('.row-checkbox');
        if (cb) {
            cb.onclick = e => e.stopPropagation();
            cb.onchange = e => {
                if (e.target.checked) selectedRepIds.add(item.repId);
                else selectedRepIds.delete(item.repId);
                updateSelectionUI();
                renderTableRows();
            };
        }
        tr.style.cursor = selectionMode ? 'pointer' : 'default';
        tr.onclick = e => {
            if (!selectionMode) return;
            if (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT' || e.target.closest('button')) return;
            if (cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); }
        };

        body.appendChild(tr);
    });
}

function getInitials(name) {
    return (name || '?').split(' ').map(n => n[0]).join('').toUpperCase().substring(0, 2);
}

// ── Selection Mode ────────────────────────────
function setupSelectionMode() {
    const btn = document.getElementById('selectModeBtn');
    const selAll = document.getElementById('selectAllBtn');
    const hdrCb = document.getElementById('headerCheckbox');
    if (btn)    btn.addEventListener('click', toggleSelectionMode);
    if (selAll) selAll.addEventListener('click', () => {
        const allSel = currentTableData.length > 0 && selectedRepIds.size === currentTableData.length;
        if (allSel) selectedRepIds.clear();
        else { selectedRepIds.clear(); currentTableData.forEach(i => selectedRepIds.add(i.repId)); }
        renderTableRows(); updateSelectionUI();
    });
    if (hdrCb) hdrCb.addEventListener('change', e => {
        if (e.target.checked) currentTableData.forEach(i => selectedRepIds.add(i.repId));
        else selectedRepIds.clear();
        renderTableRows(); updateSelectionUI();
    });
}

function toggleSelectionMode() {
    selectionMode = !selectionMode;
    if (!selectionMode) selectedRepIds.clear();
    document.querySelectorAll('.checkbox-col').forEach(c => c.style.display = selectionMode ? 'table-cell' : 'none');
    const sa = document.getElementById('selectionActions');
    if (sa) sa.style.display = selectionMode ? 'flex' : 'none';
    updateSelectionUI();
}

function updateSelectionUI() {
    const btn = document.getElementById('selectModeBtn');
    if (!btn) return;
    const count = selectedRepIds.size;
    if (selectionMode) {
        btn.textContent = count > 0 ? `${count} Seçildi (İptal)` : 'İptal';
        btn.style.cssText += ';background:#FEF2F2;color:#DC2626;border-color:#FECACA;';
    } else {
        btn.textContent = 'Seç';
        btn.style.cssText += ';background:#F3F4F6;color:#4B5563;border-color:#E5E7EB;';
    }
    const hdrCb = document.getElementById('headerCheckbox');
    if (hdrCb) hdrCb.checked = currentTableData.length > 0 && selectedRepIds.size === currentTableData.length;
}

// ── Export ────────────────────────────────────
function setupExport() {
    const dlBtn = document.getElementById('downloadBtn');
    const dd    = document.getElementById('exportDropdown');
    if (dlBtn && dd) {
        dlBtn.addEventListener('click', e => { e.stopPropagation(); dd.style.display = dd.style.display === 'block' ? 'none' : 'block'; });
        document.addEventListener('click', e => { if (!dlBtn.contains(e.target) && !dd.contains(e.target)) dd.style.display = 'none'; });
    }
    document.querySelectorAll('.export-option').forEach(btn => {
        btn.addEventListener('click', () => { exportData(btn.dataset.format); if (dd) dd.style.display = 'none'; });
    });
}

function exportData(format) {
    let data = selectedRepIds.size > 0
        ? currentTableData.filter(i => selectedRepIds.has(i.repId))
        : currentTableData;
    if (!data.length) { alert('Dışa aktarılacak veri yok.'); return; }

    const rows = data.map(i => ({
        'Temsilci': i.repName,
        'Toplam Lead': i.totalLeads,
        'Onaylandı': i.wonLeads,
        'Sözleşme': i.sozlesmeLeads,
        'Dönüş Bekleniyor': i.donusLeads,
        'Reddedildi': i.rejectedLeads,
        'Atanan Org.': i.totalOrgs,
        'Org. Listesi': i.orgNames
    }));

    const date = new Date().toLocaleDateString('tr-TR').replace(/\./g, '-');
    const fname = `National_CRM_Performance_${date}`;

    if (format === 'json') {
        const b = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
        dl(URL.createObjectURL(b), fname + '.json');
    } else if (typeof XLSX !== 'undefined') {
        const ws = XLSX.utils.json_to_sheet(rows);
        if (format === 'csv') {
            const b = new Blob([XLSX.utils.sheet_to_csv(ws)], { type: 'text/csv;charset=utf-8;' });
            dl(URL.createObjectURL(b), fname + '.csv');
        } else {
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Performans');
            XLSX.writeFile(wb, fname + '.xlsx');
        }
    }
}

function dl(url, name) {
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

// ── Navigate to details page ──────────────────
window.viewRepDetails = (repId, repNameEncoded) => {
    window.location.href = `performance-logs.html?repId=${encodeURIComponent(repId)}&repName=${repNameEncoded}`;
};

// ── Render Accordions ──────────────────────────
const LOG_TYPES = {
    'not':           { label:'Not',          icon:'📝', bg:'#EFF6FF', color:'#1D4ED8' },
    'gorusme':       { label:'Görüşme',      icon:'💬', bg:'#F0FDF4', color:'#15803D' },
    'arama':         { label:'Arama',        icon:'📞', bg:'#FFF7ED', color:'#C2410C' },
    'email':         { label:'E-posta',      icon:'📧', bg:'#FAF5FF', color:'#7E22CE' },
    'toplanti':      { label:'Toplantı',     icon:'🤝', bg:'#FFF1F2', color:'#BE123C' },
    'sozlesme':      { label:'Sözleşme',     icon:'📄', bg:'#ECFDF5', color:'#065F46' },
    'diger':         { label:'Diğer',        icon:'📌', bg:'#F8FAFC', color:'#475569' },
    'meeting':       { label:'Toplantı',     icon:'🤝', bg:'#FFF1F2', color:'#BE123C' },
    'call':          { label:'Arama',        icon:'📞', bg:'#FFF7ED', color:'#C2410C' },
    'note':          { label:'Not',          icon:'📝', bg:'#EFF6FF', color:'#1D4ED8' },
    'incoming_call': { label:'Gelen Arama',  icon:'📲', bg:'#F0FDF4', color:'#15803D' },
    'outgoing_call': { label:'Giden Arama',  icon:'📡', bg:'#FFF7ED', color:'#C2410C' },
};

function ti(type) { return LOG_TYPES[type] || LOG_TYPES['diger']; }

function fmtDate(v) {
    if (!v) return '-';
    try {
        const d = v.seconds ? new Date(v.seconds * 1000) : new Date(v);
        return d.toLocaleString('tr-TR', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' });
    } catch { return String(v); }
}

function esc(s) {
    const d = document.createElement('div');
    d.appendChild(document.createTextNode(s || ''));
    return d.innerHTML;
}

function initials(n) {
    return (n || '?').split(' ').map(x => x[0]).join('').toUpperCase().substring(0, 2);
}

function logCardHtml(log) {
    const t = ti(log.type);
    const dateVal = log.logDate || log.date;
    return `
    <div class="dt-log-card">
        <div class="dt-log-header">
            <span class="dt-log-chip" style="background:${t.bg};color:${t.color};">${t.icon} ${t.label}</span>
            <span class="dt-log-date">📅 ${fmtDate(dateVal)}</span>
            ${log.createdByName ? `<span class="dt-log-author">✍️ ${esc(log.createdByName)}</span>` : ''}
        </div>
        <div class="dt-log-note">${esc(log.note || log.content || '-')}</div>
        ${log.contactPerson ? `<div style="margin-top:4px;font-size:11.5px;color:#64748b;">👤 ${esc(log.contactPerson)}</div>` : ''}
    </div>`;
}

function renderDtOrg(data) {
    const el = document.getElementById('dtOrgAccordion');
    if (!el) return;
    if (!data.length) {
        el.innerHTML = '<p class="dt-no-log">Bu temsilciye atanmış organizasyon logu bulunamadı.</p>';
        return;
    }
    el.innerHTML = data.map(({ org, logs }, i) => {
        const id = `dtorg-${org.id}`;
        const logsHtml = logs.length
            ? logs.map(logCardHtml).join('')
            : '<p class="dt-no-log">Bu organizasyon için log yok.</p>';
        return `
        <div class="dt-acc" id="${id}">
            <div class="dt-acc-hdr" onclick="window.dtToggle('${id}')">
                <div class="dt-acc-left">
                    <div class="dt-acc-av">${initials(org.companyName)}</div>
                    <div>
                        <div class="dt-acc-name">${esc(org.companyName || 'İsimsiz')}</div>
                        <div class="dt-acc-sub">${esc(org.city || org.websiteData?.city || '')}</div>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="dt-acc-badge">${logs.length} log</span>
                    <svg class="dt-acc-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
                </div>
            </div>
            <div class="dt-acc-body"><div class="dt-acc-inner">${logsHtml}</div></div>
        </div>`;
    }).join('');
}

function renderDtLead(data) {
    const el = document.getElementById('dtLeadAccordion');
    if (!el) return;
    if (!data.length) {
        el.innerHTML = '<p class="dt-no-log">Bu temsilciye atanmış lead logu bulunamadı.</p>';
        return;
    }
    el.innerHTML = data.map(({ lead, logs }) => {
        const id = `dtlead-${lead.id}`;
        const name = lead.websiteData?.companyName || 'İsimsiz Lead';
        const statusMap = { onaylandi:'✅ Onaylandı', reddedildi:'❌ Reddedildi', sozlesme_gonderildi:'📄 Sözleşme', donus_bekleniyor:'⏳ Dönüş Bekleniyor' };
        const sub = statusMap[lead.status] || lead.status || '';
        const logsHtml = logs.length
            ? logs.map(logCardHtml).join('')
            : '<p class="dt-no-log">Bu lead için log yok.</p>';
        return `
        <div class="dt-acc" id="${id}">
            <div class="dt-acc-hdr" onclick="window.dtToggle('${id}')">
                <div class="dt-acc-left">
                    <div class="dt-acc-av lead">${initials(name)}</div>
                    <div>
                        <div class="dt-acc-name">${esc(name)}</div>
                        <div class="dt-acc-sub">${sub}</div>
                    </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="dt-acc-badge">${logs.length} log</span>
                    <svg class="dt-acc-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
                </div>
            </div>
            <div class="dt-acc-body"><div class="dt-acc-inner">${logsHtml}</div></div>
        </div>`;
    }).join('');
}
