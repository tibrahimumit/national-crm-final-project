import { db, auth } from '../js/firebase-config.js';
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
import { showToast } from '../js/ui-utils.js';
import { initSidebarGmail, getCurrentUserGmailId, getGmailConnection } from '../js/gmail-auth.js';
import { sendEmail } from '../mail/gmail.js';
import { getRepresentatives } from '../users/userService.js';
import { PAGE_SIZE } from '../js/config.js';
import { initLeadLogsOverlay, setLeadLogsUser } from './lead-logs.js';

// --- Configuration & State ---
let currentUser = null;
let leads = [];           // Firestore'dan yüklenen tüm kayıtlar (buffer)
let representatives = [];
let citiesData = [];
let districtsData = [];
// creatorsMap kaldırıldı - artık users collection'ından direkt yükleniyor
const LEADS_COLLECTION = 'leads';
const REPRESENTATIVES_COLLECTION = 'representatives';

// --- Pagination State ---
let lastLeadDoc = null;   // Firestore cursor
let hasMoreLeads = true;  // Daha fazla veri var mı?
let isLoadingLeads = false;
let loadAllMode = false;  // Tümünü yükle modu

export function setLoadAllMode(val) {
    loadAllMode = val;
    resetAndLoadLeads();
}

// --- Metrics Cache (bir kez hesaplanır, sayfa yenilenene kadar sabit) ---
let metricsCache = null;

// IntersectionObserver - son kart görününce yeni sayfa yükle
const leadsObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting && hasMoreLeads && !isLoadingLeads) {
            loadMoreLeads();
        }
    });
}, { rootMargin: '200px' });

function setupLeadsObserver() {
    leadsObserver.disconnect();
    if (!hasMoreLeads) return;
    const cards = document.querySelectorAll('#leadsGrid .lead-card');
    if (cards.length === 0) return;
    leadsObserver.observe(cards[cards.length - 1]);
}

function showLeadsLoadingBar(show) {
    const bar = document.getElementById('leadsLoadingBar');
    if (bar) bar.style.display = show ? 'flex' : 'none';
}

// Selection Mode State
let selectionMode = false;
const selectedLeads = new Set();


// --- Helper Functions ---
function formatDate(timestamp) {
    if (!timestamp) return '-';

    try {
        const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
        const day = date.getDate();
        const monthNames = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
            'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
        const month = monthNames[date.getMonth()];
        const year = date.getFullYear();
        const hours = date.getHours().toString().padStart(2, '0');
        const minutes = date.getMinutes().toString().padStart(2, '0');

        return `${day} ${month} ${year}, ${hours}:${minutes}`;
    } catch (error) {
        console.error('Date formatting error:', error);
        return '-';
    }
}

// --- Initialization ---
export async function initLeads(user) {
    currentUser = user;
    if (!currentUser) return;
    console.log("Leads initialized for:", currentUser.uid);
    setTimeout(initSidebarGmail, 1000);
    await loadCityDistrictData();
    await loadRepresentatives();
    await loadAllUsersToCreatedByFilter();
    // Metrikler bir kez hesaplanır, sayfa yenilenene kadar sabit kalır
    loadAndCacheMetrics();
    await resetAndLoadLeads();
    setupFilters();
    setupModal();
    setupSelectionMode();
    // Lead Logs
    setLeadLogsUser(user);
    initLeadLogsOverlay();
}

// --- City / District Data ---
async function loadCityDistrictData() {
    try {
        const [citiesRes, districtsRes] = await Promise.all([
            fetch('../data/sehirler.json'),
            fetch('../data/ilceler.json')
        ]);
        citiesData = await citiesRes.json();
        districtsData = await districtsRes.json();

        // Populate filter city dropdown
        const filterCity = document.getElementById('filterCity');
        if (filterCity) {
            citiesData.forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.sehir_id;
                opt.textContent = c.sehir_adi;
                filterCity.appendChild(opt);
            });
            updateTomSelect('filterCity');
        }

        // Populate modal city dropdown
        populateModalCitySelect();
    } catch (err) {
        console.error('City/district data load error:', err);
    }
}

function populateModalCitySelect() {
    const citySelect = document.getElementById('city');
    if (!citySelect) return;
    if (citySelect.tomselect) citySelect.tomselect.destroy();
    citySelect.innerHTML = '<option value="">Seçiniz...</option>';
    citiesData.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.sehir_id;
        opt.dataset.name = c.sehir_adi;
        opt.textContent = c.sehir_adi;
        citySelect.appendChild(opt);
    });
    updateTomSelect('city');
}

function populateDistrictSelect(selectId, cityId, includeAll = false) {
    const select = document.getElementById(selectId);
    if (!select) return;
    if (select.tomselect) select.tomselect.destroy();
    select.innerHTML = includeAll
        ? '<option value="all">Tümü</option>'
        : '<option value="">Seçiniz...</option>';
    if (!cityId || cityId === 'all') return;
    const cityIdStr = String(cityId);
    districtsData
        .filter(d => String(d.sehir_id) === cityIdStr)
        .forEach(d => {
            const opt = document.createElement('option');
            opt.value = d.ilce_id;
            opt.dataset.name = d.ilce_adi;
            opt.textContent = d.ilce_adi;
            select.appendChild(opt);
        });
    updateTomSelect(selectId);
}

function updateTomSelect(selectId) {
    const el = document.getElementById(selectId);
    if (!el || !window.TomSelect) return;
    if (el.tomselect) {
        el.tomselect.sync();
    } else {
        new TomSelect(el, {
            create: false,
            sortField: { field: 'text', direction: 'asc' }
        });
    }
}

// --- Creators Dropdown (users collection'ından bir kez yüklenir) ---
async function loadAllUsersToCreatedByFilter() {
    const select = document.getElementById('filterCreatedBy');
    if (!select) return;
    try {
        const usersSnap = await getDocs(collection(db, 'users'));
        // İlk "Tümü" option'ı koru, geri kalanını temizle
        while (select.options.length > 1) select.remove(1);
        usersSnap.forEach(docSnap => {
            const u = docSnap.data();
            const name = u.displayName || u.firstName && u.lastName
                ? `${u.firstName || ''} ${u.lastName || ''}`.trim()
                : u.email || docSnap.id;
            const opt = document.createElement('option');
            opt.value = docSnap.id; // uid
            opt.textContent = name;
            select.appendChild(opt);
        });
        console.log(`[Leads] Ekleyen filtresi: ${usersSnap.size} kullanıcı yüklendi.`);
    } catch (err) {
        console.error('[Leads] Kullanıcılar yüklenemedi:', err);
    }
}

// --- Load Representatives (Users) ---
async function loadRepresentatives() {
    try {
        // Fetch only representatives (users with isRepresentative = true)
        const reps = await getRepresentatives();

        representatives = reps.map(rep => ({
            ...rep,
            fullName: rep.displayName || `${rep.firstName} ${rep.lastName}`
        }));

        // Populate representative dropdown
        const repSelect = document.getElementById('representativeSelect');
        const filterRep = document.getElementById('filterRepresentative');

        if (repSelect) {
            repSelect.innerHTML = '<option value="">Seçiniz...</option>';
            representatives.forEach(rep => {
                const option = document.createElement('option');
                option.value = rep.id;
                option.textContent = rep.fullName;
                option.dataset.email = rep.email;
                repSelect.appendChild(option);
            });
        }

        if (filterRep) {
            // Keep existing options (all, unassigned) and add representatives
            // Clear only dynamic options
            while (filterRep.options.length > 2) {
                filterRep.remove(2);
            }

            representatives.forEach(rep => {
                const option = document.createElement('option');
                option.value = rep.id;
                option.textContent = rep.fullName;
                filterRep.appendChild(option);
            });
        }

        console.log("Representatives loaded:", representatives.length);
    } catch (error) {
        console.error("Error loading representatives:", error);
    }
}

// --- Firestore Constraint Builder ---
// Aktif filtre değerlerinden Firestore where/orderBy constraint listesi oluşturur.
// Metin araması (search) hariç tüm filtreler Firebase'e gönderilir.
function buildLeadsFirestoreConstraints() {
    const statusVal = document.getElementById('filterStatus')?.value || 'all';
    const sourceVal = document.getElementById('filterSource')?.value || 'all';
    const repVal = document.getElementById('filterRepresentative')?.value || 'all';
    const createdByVal = document.getElementById('filterCreatedBy')?.value || 'all';
    const dateVal = document.getElementById('filterDate')?.value || 'all';
    const startDateVal = document.getElementById('startDate')?.value;
    const endDateVal = document.getElementById('endDate')?.value;
    const cityFilterId = document.getElementById('filterCity')?.value || 'all';
    const districtFilterId = document.getElementById('filterDistrict')?.value || 'all';
    const sortVal = document.getElementById('sortLeads')?.value || 'newest';

    const constraints = [];
    const now = new Date();

    // Durum filtresi (equality)
    if (statusVal !== 'all') {
        constraints.push(where('status', '==', statusVal));
    }

    // Kaynak filtresi (equality)
    if (sourceVal !== 'all') {
        constraints.push(where('source', '==', sourceVal));
    }

    // Temsilci filtresi (equality veya null)
    if (repVal === 'unassigned') {
        constraints.push(where('representativeId', '==', null));
    } else if (repVal !== 'all') {
        constraints.push(where('representativeId', '==', repVal));
    }

    // Ekleyen kişi filtresi (server-side)
    if (createdByVal !== 'all') {
        constraints.push(where('createdBy', '==', createdByVal));
    }

    // İl filtresi - nested field (equality)
    if (cityFilterId !== 'all') {
        const cityObj = citiesData.find(c => String(c.sehir_id) === String(cityFilterId));
        if (cityObj) {
            constraints.push(where('websiteData.city', '==', cityObj.sehir_adi));

            // İlçe filtresi - yalnızca il seçiliyken aktif (equality)
            if (districtFilterId !== 'all') {
                const districtObj = districtsData.find(d => String(d.ilce_id) === String(districtFilterId));
                if (districtObj) {
                    constraints.push(where('websiteData.district', '==', districtObj.ilce_adi));
                }
            }
        }
    }

    // Tarih filtresi - createdAt üzerinde range (orderBy ile aynı alan, composite index gerektirir)
    if (dateVal === 'today') {
        const start = Timestamp.fromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
        constraints.push(where('createdAt', '>=', start));
    } else if (dateVal === 'week') {
        const s = new Date(now); s.setDate(now.getDate() - 7);
        constraints.push(where('createdAt', '>=', Timestamp.fromDate(s)));
    } else if (dateVal === 'month') {
        constraints.push(where('createdAt', '>=', Timestamp.fromDate(new Date(now.getFullYear(), now.getMonth(), 1))));
    } else if (dateVal === 'custom') {
        if (startDateVal) {
            const s = new Date(startDateVal); s.setHours(0, 0, 0, 0);
            constraints.push(where('createdAt', '>=', Timestamp.fromDate(s)));
        }
        if (endDateVal) {
            const e = new Date(endDateVal); e.setHours(23, 59, 59, 999);
            constraints.push(where('createdAt', '<=', Timestamp.fromDate(e)));
        }
    }

    // Sıralama (her zaman createdAt üzerinde)
    const sortDir = sortVal === 'oldest' ? 'asc' : 'desc';
    constraints.push(orderBy('createdAt', sortDir));

    return constraints;
}

// --- CRUD Operations ---

// Pagination: sıfırla ve baştan yükle
async function resetAndLoadLeads() {
    lastLeadDoc = null;
    hasMoreLeads = true;
    leads = [];
    await loadMoreLeads();
}

// Firestore'dan sonraki PAGE_SIZE kaydı yükle
async function loadMoreLeads() {
    if (!currentUser || isLoadingLeads || !hasMoreLeads) return;
    isLoadingLeads = true;
    showLeadsLoadingBar(true);

    try {
        const leadsRef = collection(db, LEADS_COLLECTION);
        const constraints = [...buildLeadsFirestoreConstraints()];
        if (!loadAllMode) {
            constraints.push(limit(PAGE_SIZE));
            if (lastLeadDoc) constraints.push(startAfter(lastLeadDoc));
        }
        const q = query(leadsRef, ...constraints);

        console.log(`[Leads] Firestore'dan yükleniyor... (cursor: ${lastLeadDoc ? 'var' : 'başlangıç'}, buffer: ${leads.length} kayıt)`);

        const querySnapshot = await getDocs(q);

        if (querySnapshot.empty) {
            hasMoreLeads = false;
            console.log('[Leads] Firestore: daha fazla veri yok.');
            renderLeads();
            return;
        }

        lastLeadDoc = loadAllMode ? null : querySnapshot.docs[querySnapshot.docs.length - 1];
        hasMoreLeads = loadAllMode ? false : querySnapshot.docs.length === PAGE_SIZE;

        querySnapshot.forEach((docSnap) => {
            const data = docSnap.data();
            // Webhook timestamp normalize
            if (data.createdAt && typeof data.createdAt === 'object' && !data.createdAt.toDate && data.createdAt._seconds !== undefined) {
                const date = new Date(data.createdAt._seconds * 1000);
                data.createdAt = { toDate: () => date, seconds: data.createdAt._seconds, nanoseconds: data.createdAt._nanoseconds || 0 };
            }
            if (data.updatedAt && typeof data.updatedAt === 'object' && !data.updatedAt.toDate && data.updatedAt._seconds !== undefined) {
                const date = new Date(data.updatedAt._seconds * 1000);
                data.updatedAt = { toDate: () => date, seconds: data.updatedAt._seconds, nanoseconds: data.updatedAt._nanoseconds || 0 };
            }
            leads.push({ id: docSnap.id, ...data });
        });

        console.log(`[Leads] ${querySnapshot.docs.length} yeni kayıt eklendi. Toplam buffer: ${leads.length}. Daha fazla: ${hasMoreLeads}`);

        // Metrikler sadece ilk yüklemede hesaplanır
        if (!metricsCache) {
            updateMetrics();
        }

        renderLeads();
        updateSelectionUI();
    } catch (error) {
        console.error("Error loading leads:", error);
    } finally {
        // ÖNEMLİ: isLoadingLeads'i finally'de false yap, SONRA recursive çağrı yap
        isLoadingLeads = false;
        showLeadsLoadingBar(false);
    }

    // finally'den sonra: filtre sonucu yeterliyse yükle
    // (isLoadingLeads artık false olduğu için recursive çağrı çalışacak)
    const filtered = getFilteredLeads();
    console.log(`[Leads] Filtre sonucu: ${filtered.length} kayıt. hasMoreLeads: ${hasMoreLeads}`);
    if (filtered.length < PAGE_SIZE && hasMoreLeads) {
        console.log('[Leads] Yeterli filtreli kayıt yok, bir sonraki sayfa yükleniyor...');
        await loadMoreLeads();
    }
}

// Yüklenen lead buffer'ına metin araması ve ekleyen filtresi uygular.
// Diğer tüm filtreler (status, source, rep, city, district, tarih) artık
// Firebase server-side (buildLeadsFirestoreConstraints) tarafından yapılır.
function getFilteredLeads() {
    const searchVal = document.getElementById('leadSearch')?.value.toLowerCase() || '';

    if (searchVal.length === 1) return []; // 1 karakter: aramayı tetikleme

    let filtered = [...leads];

    // Ekleyen kişi filtresi artık server-side (buildLeadsFirestoreConstraints)

    if (!searchVal || searchVal.length < 2) return filtered;

    return filtered.filter(lead =>
        lead.websiteData?.companyName?.toLowerCase().includes(searchVal) ||
        lead.websiteData?.managerFirstName?.toLowerCase().includes(searchVal) ||
        lead.websiteData?.managerLastName?.toLowerCase().includes(searchVal) ||
        lead.websiteData?.email?.toLowerCase().includes(searchVal) ||
        lead.websiteData?.phone?.toLowerCase().includes(searchVal) ||
        lead.websiteData?.city?.toLowerCase().includes(searchVal) ||
        lead.websiteData?.district?.toLowerCase().includes(searchVal)
    );
}

// --- Duplicate Kontrol ---
// companyName'i normalize et (küçük harf, fazla boşlukları temizle)
function normalizeCompanyName(name) {
    return (name || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// Firebase'de aynı isimde lead var mı kontrol et
// Varsa lead objesini döner, yoksa null
async function findDuplicateLeadByName(companyName) {
    if (!companyName) return null;
    const normalized = normalizeCompanyName(companyName);
    const leadsRef = collection(db, LEADS_COLLECTION);
    const q = query(leadsRef, where('websiteData.companyNameNormalized', '==', normalized));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return { id: snap.docs[0].id, ...snap.docs[0].data() };
}

// Add New Lead
export async function addLead(leadData) {
    if (!currentUser) return;

    try {
        const leadsRef = collection(db, LEADS_COLLECTION);

        // companyName normalize et ve duplicate kontrolü yap
        const rawName = leadData.websiteData?.companyName || '';
        const normalizedName = normalizeCompanyName(rawName);

        const duplicate = await findDuplicateLeadByName(rawName);
        if (duplicate) {
            const dupName = duplicate.websiteData?.companyName || rawName;
            showToast(`⚠️ "${dupName}" adında bir lead zaten mevcut! Aynı isimde lead eklenemez.`, 'warning');
            throw new Error('DUPLICATE_LEAD');
        }

        // Normalize edilmiş ismi de kaydet (Firestore sorgusu için)
        if (leadData.websiteData) {
            leadData.websiteData.companyNameNormalized = normalizedName;
        }

        const newLead = {
            ...leadData,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: currentUser.uid,
            createdByEmail: currentUser.email,
            createdByName: currentUser.displayName || currentUser.email
        };

        const docRef = await addDoc(leadsRef, newLead);
        console.log("Lead added with ID:", docRef.id);

        // Yeni lead eklenince metrik cache sıfırla ve yeniden hesapla
        metricsCache = null;
        loadAndCacheMetrics();
        await resetAndLoadLeads();
        showToast('Lead başarıyla eklendi!', 'success');
        return docRef.id;
    } catch (error) {
        console.error("Error adding lead:", error);
        showToast('Lead eklenirken bir hata oluştu!', 'error');
        throw error;
    }
}

// Update Lead
export async function updateLead(leadId, updateData) {
    if (!currentUser) return;

    try {
        const leadRef = doc(db, LEADS_COLLECTION, leadId);
        await updateDoc(leadRef, {
            ...updateData,
            updatedAt: serverTimestamp(),
            updatedBy: currentUser.uid
        });

        const index = leads.findIndex(l => l.id === leadId);
        if (index !== -1) {
            leads[index] = { ...leads[index], ...updateData };
            renderLeads();
            updateMetrics();
        }
        showToast('Lead başarıyla güncellendi!', 'success');
    } catch (error) {
        console.error("Error updating lead:", error);
        showToast('Lead güncellenirken bir hata oluştu!', 'error');
    }
}

// Delete Lead
export async function deleteLead(leadId) {
    if (!currentUser) return;

    if (!confirm("Bu lead'i silmek istediğinizden emin misiniz?")) return;

    try {
        await deleteDoc(doc(db, LEADS_COLLECTION, leadId));
        leads = leads.filter(l => l.id !== leadId);
        selectedLeads.delete(leadId);
        // Silme işleminde metrik cache sıfırla ve yeniden hesapla
        metricsCache = null;
        loadAndCacheMetrics();
        renderLeads();
        updateSelectionUI();
        showToast('Lead başarıyla silindi!', 'success');
    } catch (error) {
        console.error("Error deleting lead:", error);
        showToast('Lead silinirken bir hata oluştu!', 'error');
    }
}

// --- Filtering & Rendering ---

function setupFilters() {
    const filterStatus = document.getElementById('filterStatus');
    const filterSource = document.getElementById('filterSource');
    const filterRepresentative = document.getElementById('filterRepresentative');
    const filterDate = document.getElementById('filterDate');
    const filterCity = document.getElementById('filterCity');
    const filterDistrict = document.getElementById('filterDistrict');
    const filterDistrictGroup = document.getElementById('filterDistrictGroup');
    const sortLeads = document.getElementById('sortLeads');
    const searchInput = document.getElementById('leadSearch');
    const startDate = document.getElementById('startDate');
    const endDate = document.getElementById('endDate');
    const customDateRange = document.getElementById('customDateRange');

    const addListener = (el, event, handler) => {
        if (el) el.addEventListener(event, handler);
    };

    const filterCreatedBy = document.getElementById('filterCreatedBy');

    // Filtre değişince Firestore cursor'ı sıfırla ve yeniden yükle (server-side filtreleme)
    addListener(filterStatus, 'change', () => resetAndLoadLeads());
    addListener(filterSource, 'change', () => resetAndLoadLeads());
    addListener(filterRepresentative, 'change', () => resetAndLoadLeads());
    // Ekleyen kişi filtresi server-side (Firestore'dan yeniden yükle)
    addListener(filterCreatedBy, 'change', () => resetAndLoadLeads());
    addListener(filterDate, 'change', () => {
        if (filterDate.value === 'custom') {
            customDateRange.style.display = 'flex';
        } else {
            customDateRange.style.display = 'none';
        }
        resetAndLoadLeads();
    });
    addListener(filterCity, 'change', () => {
        const cityId = filterCity.value;
        if (cityId && cityId !== 'all') {
            populateDistrictSelect('filterDistrict', cityId, true);
            if (filterDistrictGroup) filterDistrictGroup.style.display = 'flex';
        } else {
            if (filterDistrict) { filterDistrict.innerHTML = '<option value="all">Tümü</option>'; }
            if (filterDistrictGroup) filterDistrictGroup.style.display = 'none';
        }
        resetAndLoadLeads();
    });
    addListener(filterDistrict, 'change', () => resetAndLoadLeads());
    // Sıralama değişince Firestore'dan sıfırdan yükle
    addListener(sortLeads, 'change', () => resetAndLoadLeads());
    // Arama: en az 2 karakter veya boş olunca yalnızca client-side render et
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            const val = searchInput.value;
            if (val.length === 0 || val.length >= 2) {
                renderLeads();
            }
        });
    }
    addListener(startDate, 'change', () => resetAndLoadLeads());
    addListener(endDate, 'change', () => resetAndLoadLeads());

    const clearBtn = document.getElementById('clearFiltersBtn');
    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            if (filterStatus) filterStatus.value = 'all';
            if (filterSource) filterSource.value = 'all';
            if (filterRepresentative) filterRepresentative.value = 'all';
            if (filterCreatedBy) filterCreatedBy.value = 'all';
            if (filterDate) filterDate.value = 'all';
            if (filterCity) filterCity.value = 'all';
            if (filterDistrict) filterDistrict.innerHTML = '<option value="all">Tümü</option>';
            if (filterDistrictGroup) filterDistrictGroup.style.display = 'none';
            if (sortLeads) sortLeads.value = 'newest';
            if (searchInput) searchInput.value = '';
            if (startDate) startDate.value = '';
            if (endDate) endDate.value = '';
            if (customDateRange) customDateRange.style.display = 'none';
            resetAndLoadLeads();
        });
    }
}

function renderLeads() {
    const container = document.getElementById('leadsGrid');
    if (!container) return;

    container.innerHTML = '';

    const sortVal = document.getElementById('sortLeads')?.value || 'newest';
    let filtered = getFilteredLeads();

    // Sıralama
    filtered.sort((a, b) => {
        const dateA = a.createdAt ? (typeof a.createdAt.toDate === 'function' ? a.createdAt.toDate() : new Date(a.createdAt)) : new Date();
        const dateB = b.createdAt ? (typeof b.createdAt.toDate === 'function' ? b.createdAt.toDate() : new Date(b.createdAt)) : new Date();
        return sortVal === 'newest' ? dateB - dateA : dateA - dateB;
    });

    const resultsCount = document.getElementById('resultsCount');
    if (resultsCount) resultsCount.textContent = filtered.length + (hasMoreLeads ? '+' : '');

    if (filtered.length === 0) {
        const searchVal = document.getElementById('leadSearch')?.value || '';
        if (searchVal.length === 1) {
            container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><p>Arama için en az 2 karakter girin.</p></div>`;
        } else if (!hasMoreLeads) {
            container.innerHTML = `
                <div class="empty-state">
                    <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" style="color: #ccc; margin-bottom: 15px;">
                        <circle cx="12" cy="12" r="10"></circle>
                        <line x1="12" y1="8" x2="12" y2="12"></line>
                        <line x1="12" y1="12" x2="15" y2="15"></line>
                    </svg>
                    <p>Lead bulunamadı.</p>
                </div>
            `;
        }
        setupLeadsObserver();
        return;
    }

    filtered.forEach(lead => {
        const card = createLeadCard(lead);
        container.appendChild(card);
    });

    // Son kartı izle - görününce daha fazla yükle
    setupLeadsObserver();

    // Yeterli sonuç yoksa ve daha fazla veri varsa otomatik devam et
    if (filtered.length < PAGE_SIZE && hasMoreLeads && !isLoadingLeads) {
        loadMoreLeads();
    }
}

function createLeadCard(lead) {
    const card = document.createElement('div');
    const statusClass = lead.status ? `status-${lead.status}` : '';
    card.className = `lead-card ${statusClass}`;

    const sourceBadge = getSourceBadge(lead.source);
    const statusBadge = getStatusCapsules(lead);
    const representativeInfo = lead.representativeName ? `
        <div class="lead-representative">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                <circle cx="12" cy="7" r="4"></circle>
            </svg>
            <span>${escapeHtml(lead.representativeName)}</span>
        </div>
    ` : '<div class="lead-representative" style="color: #999; font-style: italic;">Atanmamış</div>';

    const creatorName = lead.createdByName || lead.createdByEmail || null;
    const creatorInfo = creatorName ? `
        <div class="lead-creator">
            <span>✏️ ${escapeHtml(creatorName)}</span>
        </div>
    ` : '';

    const managerName = [lead.websiteData?.managerFirstName, lead.websiteData?.managerLastName]
        .filter(Boolean).join(' ') || '-';

    const missingInfoCount = lead.missingInformation ?
        Object.values(lead.missingInformation).filter(v => v === true).length : 0;

    const missingInfoIndicator = missingInfoCount > 0 ? `
        <div class="missing-info-indicator">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="12" y1="8" x2="12" y2="12"></line>
                <line x1="12" y1="16" x2="12.01" y2="16"></line>
            </svg>
            ${missingInfoCount} eksik bilgi
        </div>
    ` : '';

    let rejectionReasonHtml = '';
    if (lead.status === 'reddedildi') {
        const hasReason = !!lead.rejectionReason;
        const reasonText = escapeHtml(lead.rejectionReason || '');
        
        rejectionReasonHtml = `
            <div id="rej-view-${lead.id}" style="display: ${hasReason ? 'block' : 'none'}; margin-top: 10px; background: #FFEBEE; padding: 10px; border-radius: 8px; border: 1px solid #FFCDD2;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <div style="font-size: 11px; font-weight: 600; color: #D32F2F;">Ret Sebebi:</div>
                    <button type="button" onclick="event.stopPropagation(); document.getElementById('rej-view-${lead.id}').style.display='none'; document.getElementById('rej-edit-${lead.id}').style.display='flex';" 
                            style="background: none; border: none; color: #D32F2F; font-size: 11px; font-weight: 600; cursor: pointer; text-decoration: underline;">Düzenle</button>
                </div>
                <div style="font-size: 12px; color: #333; line-height: 1.4;">${reasonText}</div>
            </div>
            
            <div id="rej-edit-${lead.id}" class="inline-rejection-box" style="display: ${hasReason ? 'none' : 'flex'}; flex-direction: column; gap: 6px; margin-top: 10px; background: #FFEBEE; padding: 10px; border-radius: 8px; border: 1px solid #FFCDD2;">
                <div style="font-size: 11px; font-weight: 600; color: #D32F2F;">Ret Sebebi:</div>
                <div style="display: flex; gap: 8px;">
                    <input type="text" id="rej-input-${lead.id}" 
                           value="${reasonText}" 
                           placeholder="Reddetme sebebini yazın..." 
                           style="flex: 1; padding: 6px 10px; border: 1px solid #FFCDD2; border-radius: 6px; font-size: 12px; outline: none; background: #fff; color: #333;"
                           onclick="event.stopPropagation()"
                           onkeydown="if(event.key==='Enter') { event.preventDefault(); window.saveInlineRejectionReason('${lead.id}'); }">
                    <button type="button" onclick="event.stopPropagation(); window.saveInlineRejectionReason('${lead.id}')" 
                            style="padding: 6px 12px; background: #D32F2F; color: white; border: none; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer;">Kaydet</button>
                </div>
            </div>
        `;
    }

    // Checkbox for selection mode
    const isSelected = selectedLeads.has(lead.id);
    const selectionCheckbox = `
        <div class="lead-selection-checkbox" style="display: ${selectionMode ? 'flex' : 'none'}; margin-right: 15px; align-self: center;">
            <input type="checkbox" class="select-lead-cb" data-id="${lead.id}" ${isSelected ? 'checked' : ''} onchange="toggleLeadSelection('${lead.id}', this.checked)">
        </div>
    `;

    card.innerHTML = `
        <div style="display: flex; width: 100%;">
            ${selectionCheckbox}
            <div style="flex: 1;">
                <div class="lead-header" style="display: flex; justify-content: space-between; align-items: flex-start; width: 100%;">
                    <h3 class="lead-title" style="margin-right: 10px;">${escapeHtml(lead.websiteData?.companyName || 'İsimsiz Lead')}</h3>
                    <div style="display: flex; gap: 8px; align-items: center; flex-shrink: 0;">
                        ${sourceBadge}
                        <button class="ai-analyze-btn" title="Yapay Zeka ile Analiz Et" onclick="event.stopPropagation(); window.openAIAnalysis('${lead.id}')" style="background: none; border: none; cursor: pointer; color: #764ba2; display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 50%; background-color: #f3e8ff; transition: all 0.2s; font-size: 16px;">
                            🤖
                        </button>
                    </div>
                </div>
                
                <div class="lead-body">
                    <div class="lead-info-row">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                            <circle cx="12" cy="7" r="4"></circle>
                        </svg>
                        <span>${escapeHtml(managerName)}</span>
                    </div>
                    
                    ${lead.websiteData?.phone ? `
                        <div class="lead-info-row">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>
                            </svg>
                            <span>${escapeHtml(lead.websiteData.phone)}</span>
                        </div>
                    ` : ''}
                    
                    ${lead.websiteData?.email ? `
                        <div class="lead-info-row">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path>
                                <polyline points="22,6 12,13 2,6"></polyline>
                            </svg>
                            <span>${escapeHtml(lead.websiteData.email)}</span>
                        </div>
                    ` : ''}

                    ${lead.websiteData?.city ? `
                        <div class="lead-info-row">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                                <circle cx="12" cy="10" r="3"></circle>
                            </svg>
                            <span>${escapeHtml(lead.websiteData.city)}${lead.websiteData.district ? ' / ' + escapeHtml(lead.websiteData.district) : ''}</span>
                        </div>
                    ` : ''}
                    
                    ${lead.websiteData?.description ? `
                        <div class="description-wrapper">
                            <p class="lead-description" id="desc-${lead.id}">${escapeHtml(lead.websiteData.description)}</p>
                            <button class="desc-toggle-btn" onclick="window.toggleLeadDescription('${lead.id}', this)">Daha Fazla</button>
                        </div>
                    ` : ''}
                    
                    ${statusBadge}
                    ${missingInfoIndicator}
                    ${rejectionReasonHtml}

                    <div class="lead-dates">
                        <div class="lead-date-item">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
                                <line x1="16" y1="2" x2="16" y2="6"></line>
                                <line x1="8" y1="2" x2="8" y2="6"></line>
                                <line x1="3" y1="10" x2="21" y2="10"></line>
                            </svg>
                            <span class="date-label">Kayıt Tarihi:</span>
                            <span class="date-value">${formatDate(lead.createdAt)}</span>
                        </div>
                        ${lead.updatedAt && lead.createdAt && formatDate(lead.updatedAt) !== formatDate(lead.createdAt) ? `
                            <div class="lead-date-item">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <circle cx="12" cy="12" r="10"></circle>
                                    <polyline points="12 6 12 12 16 14"></polyline>
                                </svg>
                                <span class="date-label">Güncellenme:</span>
                                <span class="date-value">${formatDate(lead.updatedAt)}</span>
                            </div>
                        ` : ''}
                    </div>

                    <div class="lead-meta-row">
                        ${representativeInfo}
                        ${creatorInfo}
                    </div>
                </div>

                <div class="lead-footer">
                    <button class="action-btn log-btn" data-action="log" data-lead-id="${lead.id}" data-lead-name="${escapeHtml(lead.websiteData?.companyName || 'İsimsiz Lead')}" title="Log Ekle / Görüntüle">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                            <polyline points="14 2 14 8 20 8"></polyline>
                            <line x1="16" y1="13" x2="8" y2="13"></line>
                            <line x1="16" y1="17" x2="8" y2="17"></line>
                            <polyline points="10 9 9 9 8 9"></polyline>
                        </svg>
                    </button>
                    <button class="action-btn notification-btn" data-action="notification" data-lead-id="${lead.id}" title="Bildirim Ekle">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
                            <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
                        </svg>
                    </button>
                    <button class="action-btn edit" data-action="edit" data-lead-id="${lead.id}" title="Düzenle">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                        </svg>
                    </button>
                    <button class="action-btn delete" data-action="delete" data-lead-id="${lead.id}" title="Sil">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                            <line x1="10" y1="11" x2="10" y2="17"></line>
                            <line x1="14" y1="11" x2="14" y2="17"></line>
                        </svg>
                    </button>
                </div>
            </div>
        </div>
    `;
    card.addEventListener('click', (e) => {
        // Handle action buttons (edit / delete / notification) via data attributes
        const actionBtn = e.target.closest('[data-action]');
        if (actionBtn) {
            e.stopPropagation();
            const id = actionBtn.dataset.leadId;
            switch (actionBtn.dataset.action) {
                case 'log':
                    window.openLeadLogsOverlay(id, actionBtn.dataset.leadName || id);
                    break;
                case 'notification':
                    window.openNotificationModalForLead(id);
                    break;
                case 'edit':
                    window.editLead(id);
                    break;
                case 'delete':
                    window.deleteLeadWrapper(id);
                    break;
            }
            return;
        }

        // Selection mode toggle on card body
        if (!selectionMode) return;
        if (e.target.type === 'checkbox' || e.target.closest('button') || e.target.closest('a')) return;

        const cb = card.querySelector('.select-lead-cb');
        if (cb) cb.click();
    });

    return card;
}

// --- Selection Mode Functions ---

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
        deleteSelectedBtn.addEventListener('click', deleteSelectedLeads);
    }

    // Export Dropdown
    if (downloadBtn) {
        downloadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            exportDropdown.style.display = exportDropdown.style.display === 'block' ? 'none' : 'block';
        });
    }

    // Close dropdown on outside click
    document.addEventListener('click', (e) => {
        if (exportDropdown && !downloadBtn.contains(e.target) && !exportDropdown.contains(e.target)) {
            exportDropdown.style.display = 'none';
        }
    });

    // Export Options
    document.querySelectorAll('.export-option').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const format = e.currentTarget.getAttribute('data-format');
            exportSelectedLeads(format);
            if (exportDropdown) exportDropdown.style.display = 'none';
        });
    });
}

function toggleSelectMode() {
    selectionMode = !selectionMode;
    const selectModeBtn = document.getElementById('selectModeBtn');
    const selectionActions = document.getElementById('selectionActions');

    if (selectionMode) {
        updateSelectButtonText(); // Initial update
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
        selectedLeads.clear();
        // Close export dropdown when exiting select mode
        const exportDropdown = document.getElementById('exportDropdown');
        if (exportDropdown) exportDropdown.style.display = 'none';
    }

    renderLeads(); // Re-render to show/hide checkboxes
    updateSelectionUI();
}

window.toggleLeadSelection = (id, checked) => {
    if (checked) {
        selectedLeads.add(id);
    } else {
        selectedLeads.delete(id);
    }
    updateSelectionUI();
    updateSelectButtonText();
};

function updateSelectButtonText() {
    const selectModeBtn = document.getElementById('selectModeBtn');
    if (selectModeBtn && selectionMode) {
        const count = selectedLeads.size;
        selectModeBtn.textContent = `${count} Seçildi (İptal)`;
    }
}

function toggleSelectAll() {
    // Get currently visible leads (based on DOM or logic)
    const visibleIds = Array.from(document.querySelectorAll('.select-lead-cb')).map(cb => cb.getAttribute('data-id'));

    // Check if all visible are selected
    const allSelected = visibleIds.every(id => selectedLeads.has(id));

    if (allSelected) {
        // Deselect all
        visibleIds.forEach(id => selectedLeads.delete(id));
    } else {
        // Select all
        visibleIds.forEach(id => selectedLeads.add(id));
    }
    renderLeads();
    updateSelectionUI();
    updateSelectButtonText();
}

function updateSelectionUI() {
    const count = selectedLeads.size;
    const selectAllBtn = document.getElementById('selectAllBtn');

    if (selectAllBtn) {
        // Check if all visible are selected to update button text
        const visibleIds = Array.from(document.querySelectorAll('.select-lead-cb')).map(cb => cb.getAttribute('data-id'));
        if (visibleIds.length > 0 && visibleIds.every(id => selectedLeads.has(id))) {
            selectAllBtn.textContent = 'Seçimi Kaldır';
        } else {
            selectAllBtn.textContent = 'Tümünü Seç';
        }
    }
    updateSelectButtonText();
}

async function deleteSelectedLeads() {
    if (selectedLeads.size === 0) return;

    if (!confirm(`${selectedLeads.size} adet lead'i silmek istediğinizden emin misiniz?`)) return;

    const batch = writeBatch(db);
    selectedLeads.forEach(id => {
        const ref = doc(db, LEADS_COLLECTION, id);
        batch.delete(ref);
    });

    try {
        await batch.commit();
        // Update local state
        leads = leads.filter(l => !selectedLeads.has(l.id));
        selectedLeads.clear();
        // Toplu silmede metrik cache sıfırla ve yeniden hesapla
        metricsCache = null;
        loadAndCacheMetrics();
        renderLeads();
        updateSelectionUI();
        showToast('Seçilen leadler başarıyla silindi!', 'success');
    } catch (error) {
        console.error("Error batch deleting:", error);
        showToast("Bir hata oluştu: " + error.message, 'error');
    }
}

function exportSelectedLeads(format) {
    let dataToExport = leads.filter(l => selectedLeads.has(l.id));

    // If nothing selected, find visible leads
    if (dataToExport.length === 0) {
        // Filter again based on current filter values
        const statusVal = document.getElementById('filterStatus')?.value || 'all';
        const sourceVal = document.getElementById('filterSource')?.value || 'all';
        const repVal = document.getElementById('filterRepresentative')?.value || 'all';
        const searchVal = document.getElementById('leadSearch')?.value.toLowerCase() || '';

        dataToExport = leads.filter(lead => {
            const matchesStatus = statusVal === 'all' || lead.status === statusVal;
            const matchesSource = sourceVal === 'all' || lead.source === sourceVal;
            let matchesRep = true;
            if (repVal === 'unassigned') matchesRep = !lead.representativeId;
            else if (repVal !== 'all') matchesRep = lead.representativeId === repVal;

            const matchesSearch = !searchVal ||
                lead.websiteData?.companyName?.toLowerCase().includes(searchVal) ||
                lead.websiteData?.managerFirstName?.toLowerCase().includes(searchVal);

            return matchesStatus && matchesSource && matchesRep && matchesSearch;
        });
    }

    if (dataToExport.length === 0) {
        alert("Dışa aktarılacak veri bulunamadı.");
        return;
    }

    // Format data with ALL fields
    const formattedData = dataToExport.map(lead => {
        // Format status
        const statusMap = {
            'sozlesme_gonderildi': 'Sözleşme Gönderildi',
            'reddedildi': 'Reddedildi',
            'onaylandi': 'Onaylandı',
            'donus_bekleniyor': 'Dönüş Bekleniyor'
        };
        const statusText = statusMap[lead.status] || lead.status || '-';

        // Format source
        const sourceMap = {
            'website': 'Web Sitesi',
            'google_maps': 'Google Maps',
            'instagram': 'Instagram',
            'other': 'Diğer'
        };
        const sourceText = sourceMap[lead.source] || lead.source || '-';

        // Format dates
        const createdDate = lead.createdAt ? (lead.createdAt.toDate ? lead.createdAt.toDate() : new Date(lead.createdAt)) : null;
        const updatedDate = lead.updatedAt ? (lead.updatedAt.toDate ? lead.updatedAt.toDate() : new Date(lead.updatedAt)) : null;

        const createdDateStr = createdDate ? createdDate.toLocaleDateString('tr-TR', {
            day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
        }) : '-';
        const updatedDateStr = updatedDate ? updatedDate.toLocaleDateString('tr-TR', {
            day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
        }) : '-';

        // Format rejection reason
        const rejectionReason = (lead.status === 'reddedildi' && lead.rejectionReason) ? lead.rejectionReason : '-';

        return {
            'Kaynak': sourceText,
            'Şirket Adı': lead.websiteData?.companyName || '-',
            'Vergi Numarası': lead.websiteData?.taxNumber || '-',
            'Telefon': lead.websiteData?.phone || '-',
            'Yönetici Adı': lead.websiteData?.managerFirstName || '-',
            'Yönetici Soyadı': lead.websiteData?.managerLastName || '-',
            'E-posta': lead.websiteData?.email || '-',
            'İl': lead.websiteData?.city || '-',
            'İlçe': lead.websiteData?.district || '-',
            'Açıklama': lead.websiteData?.description || '-',
            'Durum': statusText,
            'Ret Nedeni': rejectionReason,
            'Müşteri Temsilcisi': lead.representativeName || 'Atanmamış',
            'Kayıt Tarihi': createdDateStr,
            'Güncelleme Tarihi': updatedDateStr
        };
    });

    const dateStr = new Date().toISOString().split('T')[0];
    const fileName = `National_CRM_Leads_${dateStr}`;

    if (typeof XLSX === 'undefined') {
        alert("Excel kütüphanesi yüklenemedi.");
        return;
    }

    if (format === 'xlsx') {
        const ws = XLSX.utils.json_to_sheet(formattedData);
        // Set column widths for better readability
        const colWidths = [
            { wch: 15 }, { wch: 30 }, { wch: 15 }, { wch: 15 }, { wch: 20 },
            { wch: 20 }, { wch: 25 }, { wch: 40 }, { wch: 20 }, { wch: 40 },
            { wch: 30 }, { wch: 25 }, { wch: 20 }, { wch: 20 }
        ];
        ws['!cols'] = colWidths;
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Leads");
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

    const count = dataToExport.length;
    showToast(`${count} lead ${format.toUpperCase()} olarak indirildi!`, 'success');
}


// --- Helper Functions ---

function getSourceBadge(source) {
    const sourceMap = {
        'web_sitesi': 'Web Sitesi',
        'referans': 'Referans',
        'sosyal_medya': 'Sosyal Medya',
        'soguk_arama': 'Soğuk Arama',
        'etkinlik_fuar': 'Etkinlik/Fuar',
        'birebir_iletisim': 'Birebir İletişim',
        'website': 'Web Sitesi',
        'google_maps': 'Google Maps',
        'instagram': 'Instagram',
        'other': 'Diğer'
    };
    return `<span class="lead-source-badge ${source}">${sourceMap[source] || source}</span>`;
}

function getStatusBadge(status) {
    const statusMap = {
        'sozlesme_gonderildi': 'Sözleşme Gönderildi',
        'reddedildi': 'Reddedildi',
        'onaylandi': 'Onaylandı',
        'donus_bekleniyor': 'Dönüş Bekleniyor'
    };
    return `<span class="lead-status-badge ${status}">${statusMap[status] || status}</span>`;
}

window.updateLeadStatusInline = async (id, newStatus) => {
    let updateData = { status: newStatus };
    if (newStatus !== 'reddedildi') {
        updateData.rejectionReason = null;
    }

    try {
        await updateLead(id, updateData);
    } catch (e) {
        console.error(e);
    }
};

window.saveInlineRejectionReason = async (id) => {
    const input = document.getElementById(`rej-input-${id}`);
    if (!input) return;
    const reason = input.value.trim();
    if (!reason) {
        // Fallback or ignore, or we can use showToast if it was imported, but let's just alert
        alert('Lütfen bir ret sebebi girin.');
        return;
    }
    try {
        await updateLead(id, { rejectionReason: reason });
    } catch(e) {
        console.error(e);
    }
};

function getStatusCapsules(lead) {
    const statuses = [
        { value: 'sozlesme_gonderildi', label: 'Sözleşme Gönderildi' },
        { value: 'donus_bekleniyor', label: 'Dönüş Bekleniyor' },
        { value: 'onaylandi', label: 'Onaylandı' },
        { value: 'reddedildi', label: 'Reddedildi' }
    ];
    
    let capsulesHtml = statuses.map(s => {
        const isActive = lead.status === s.value ? 'active' : '';
        return `<button type="button" class="status-capsule ${s.value} ${isActive}" 
                onclick="event.stopPropagation(); window.updateLeadStatusInline('${lead.id}', '${s.value}')">
            ${s.label}
        </button>`;
    }).join('');

    return `
        <div class="inline-status-capsules">
            ${capsulesHtml}
        </div>
    `;
}

async function loadAndCacheMetrics() {
    // Metrikler: tüm leadleri çek, statüse göre say
    try {
        const leadsRef = collection(db, LEADS_COLLECTION);
        const snapshot = await getDocs(query(leadsRef));

        let total = 0, onaylandi = 0, reddedildi = 0, donus_bekleniyor = 0, sozlesme_gonderildi = 0;
        snapshot.forEach(docSnap => {
            const d = docSnap.data();
            total++;
            if (d.status === 'onaylandi') onaylandi++;
            else if (d.status === 'reddedildi') reddedildi++;
            else if (d.status === 'donus_bekleniyor') donus_bekleniyor++;
            else if (d.status === 'sozlesme_gonderildi') sozlesme_gonderildi++;
        });

        metricsCache = { total, onaylandi, reddedildi, donus_bekleniyor, sozlesme_gonderildi };
        console.log(`[Leads] Metrikler yüklendi: Toplam=${total}, Onaylandı=${onaylandi}, Reddedildi=${reddedildi}, Dönüş=${donus_bekleniyor}, Sözleşme=${sozlesme_gonderildi}`);
        renderMetrics();
    } catch (err) {
        console.error('[Leads] Metrik yükleme hatası:', err);
    }
}

function renderMetrics() {
    if (!metricsCache) return;
    const el = (id) => document.getElementById(id);
    if (el('metricTotal')) el('metricTotal').textContent = metricsCache.total;
    if (el('metricOnaylandi')) el('metricOnaylandi').textContent = metricsCache.onaylandi;
    if (el('metricReddedildi')) el('metricReddedildi').textContent = metricsCache.reddedildi;
    if (el('metricDonusBekleniyor')) el('metricDonusBekleniyor').textContent = metricsCache.donus_bekleniyor;
    if (el('metricSozlesmeGonderildi')) el('metricSozlesmeGonderildi').textContent = metricsCache.sozlesme_gonderildi;
}

function updateMetrics() {
    // Eski çağrılar için uyumluluk - cache varsa göster, yoksa yükle
    if (metricsCache) {
        renderMetrics();
    }
    // Yeni yükleme tetiklenmez - loadAndCacheMetrics() zaten başlangıçta çağrılır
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

function setupModal() {
    const modal = document.getElementById('leadModal');
    const form = document.getElementById('leadForm');
    const closeBtn = document.getElementById('closeLeadModal');
    const cancelBtn = document.getElementById('cancelLeadBtn');
    const statusSelect = document.getElementById('status');

    if (!modal || !form) return;

    const closeModal = () => modal.classList.remove('active');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);

    // Close on backdrop click
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    // City → District cascade in modal
    const citySelect = document.getElementById('city');
    if (citySelect) {
        citySelect.addEventListener('change', () => {
            populateDistrictSelect('district', citySelect.value);
        });
    }

    // Toggle rejection reason based on status
    if (statusSelect) {
        statusSelect.addEventListener('change', () => {
            const rejectionGroup = document.getElementById('rejectionReasonGroup');

            if (statusSelect.value === 'reddedildi') {
                if (rejectionGroup) rejectionGroup.style.display = 'block';
            } else {
                if (rejectionGroup) rejectionGroup.style.display = 'none';
            }
        });
    }

    window.openLeadModal = (existingData = null) => {
        modal.classList.add('active');
        const isEditing = !!existingData && !!existingData.id;

        if (isEditing) {
            document.getElementById('modalTitle').textContent = 'Lead Düzenle';
            document.getElementById('leadId').value = existingData.id;
            document.getElementById('source').value = existingData.source || 'website';
            document.getElementById('companyName').value = existingData.websiteData?.companyName || '';
            document.getElementById('taxNumber').value = existingData.websiteData?.taxNumber || '';
            document.getElementById('phone').value = existingData.websiteData?.phone || '';
            document.getElementById('managerFirstName').value = existingData.websiteData?.managerFirstName || '';
            document.getElementById('managerLastName').value = existingData.websiteData?.managerLastName || '';
            document.getElementById('email').value = existingData.websiteData?.email || '';

            // City / District
            const savedCity = (existingData.websiteData?.city || '').trim();
            const savedDistrict = (existingData.websiteData?.district || '').trim();
            populateModalCitySelect();
            const cityEl = document.getElementById('city');
            if (cityEl && savedCity) {
                // Find sehir_id for the saved city name (case-insensitive for robustness)
                const savedCityLower = savedCity.toLocaleLowerCase('tr-TR');
                const cityObj = citiesData.find(c =>
                    c.sehir_adi === savedCity ||
                    c.sehir_adi.toLocaleLowerCase('tr-TR') === savedCityLower
                );
                if (cityObj) {
                    // Use TomSelect API if available, otherwise fall back to native value
                    if (cityEl.tomselect) {
                        cityEl.tomselect.setValue(String(cityObj.sehir_id), true);
                    } else {
                        cityEl.value = String(cityObj.sehir_id);
                    }
                    populateDistrictSelect('district', cityObj.sehir_id);
                    if (savedDistrict) {
                        const savedDistrictLower = savedDistrict.toLocaleLowerCase('tr-TR');
                        const districtObj = districtsData.find(d =>
                            String(d.sehir_id) === String(cityObj.sehir_id) && (
                                d.ilce_adi === savedDistrict ||
                                d.ilce_adi.toLocaleLowerCase('tr-TR') === savedDistrictLower
                            )
                        );
                        if (districtObj) {
                            // TomSelect needs a small delay to initialize after populateDistrictSelect
                            const setDistrict = () => {
                                const districtEl = document.getElementById('district');
                                if (!districtEl) return;
                                if (districtEl.tomselect) {
                                    districtEl.tomselect.setValue(String(districtObj.ilce_id), true);
                                } else {
                                    districtEl.value = String(districtObj.ilce_id);
                                }
                            };
                            setTimeout(setDistrict, 80);
                        }
                    }
                }
            }

            document.getElementById('description').value = existingData.websiteData?.description || '';
            document.getElementById('representativeSelect').value = existingData.representativeId || '';
            document.getElementById('status').value = existingData.status || '';
            document.getElementById('rejectionReason').value = existingData.rejectionReason || '';

            // Trigger status change to show/hide fields
            statusSelect.dispatchEvent(new Event('change'));

            // Load missing information checkboxes
            if (existingData.missingInformation) {
                Object.keys(existingData.missingInformation).forEach(key => {
                    const checkbox = document.getElementById(`mi_${key}`);
                    if (checkbox) {
                        checkbox.checked = existingData.missingInformation[key];
                    }
                });
            }
        } else {
            document.getElementById('modalTitle').textContent = 'Yeni Lead';
            form.reset();
            document.getElementById('leadId').value = '';
            document.getElementById('rejectionReasonGroup').style.display = 'none';
            populateModalCitySelect();
            const districtEl = document.getElementById('district');
            if (districtEl) districtEl.innerHTML = '<option value="">Seçiniz...</option>';
        }
    };

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const btn = document.getElementById('saveLeadBtn');
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Kaydediliyor...';

        const id = document.getElementById('leadId').value;
        const isEditing = !!id;

        const selectedRepId = document.getElementById('representativeSelect').value;
        const selectedRep = representatives.find(r => r.id === selectedRepId);

        // Collect missing information
        const missingInformation = {};
        const miCheckboxes = document.querySelectorAll('[id^="mi_"]');
        miCheckboxes.forEach(cb => {
            const key = cb.id.replace('mi_', '');
            missingInformation[key] = cb.checked;
        });

        // Resolve city/district names from selected option
        const cityEl = document.getElementById('city');
        const districtEl = document.getElementById('district');
        const selectedCityOpt = cityEl?.options[cityEl.selectedIndex];
        const selectedDistrictOpt = districtEl?.options[districtEl.selectedIndex];
        const cityName = selectedCityOpt?.dataset.name || selectedCityOpt?.textContent || '';
        const districtName = selectedDistrictOpt?.dataset.name || selectedDistrictOpt?.textContent || '';

        const data = {
            source: document.getElementById('source').value,
            websiteData: {
                companyName: document.getElementById('companyName').value,
                taxNumber: document.getElementById('taxNumber').value,
                phone: document.getElementById('phone').value,
                managerFirstName: document.getElementById('managerFirstName').value,
                managerLastName: document.getElementById('managerLastName').value,
                email: document.getElementById('email').value,
                city: cityEl?.value ? cityName : '',
                district: districtEl?.value ? districtName : '',
                description: document.getElementById('description').value
            },
            representativeId: selectedRepId || null,
            representativeName: selectedRep?.fullName || null,
            representativeEmail: selectedRep?.email || null,
            status: document.getElementById('status').value || null,
            rejectionReason: document.getElementById('rejectionReason').value || null,
            missingInformation: missingInformation
        };

        try {
            if (isEditing) {
                await updateLead(id, data);
            } else {
                await addLead(data);
            }
            closeModal();
        } catch (error) {
            // Duplicate lead hatası zaten showToast ile bildirildi, sadece modal açık kalsın
            if (error.message !== 'DUPLICATE_LEAD') {
                alert("Bir hata oluştu: " + error.message);
            }
        } finally {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    });
}

// --- Global Expose for Inline HTML Handlers ---

window.deleteLeadWrapper = (id) => {
    deleteLead(id);
};

window.editLead = (id) => {
    const lead = leads.find(l => l.id === id);
    if (lead && window.openLeadModal) {
        window.openLeadModal(lead);
    }
};

// Expose export function for leads.html
window.exportLeadsData = exportSelectedLeads;

// Description expand/collapse toggle
window.toggleLeadDescription = (id, btn) => {
    const desc = document.getElementById(`desc-${id}`);
    if (!desc) return;
    desc.classList.toggle('expanded');
    btn.textContent = desc.classList.contains('expanded') ? 'Daha Az' : 'Daha Fazla';
};

// Open notification modal with lead context
window.openNotificationModalForLead = (leadId) => {
    const lead = leads.find(l => l.id === leadId);
    if (!lead) return;

    const leadName = lead.websiteData?.companyName || 'Lead';

    // Store lead context for notification
    window.currentLeadContext = {
        leadId: leadId,
        leadName: leadName,
        leadData: lead
    };

    // Open notification modal (from notifications page)
    if (typeof window.openNotificationModal === 'function') {
        window.openNotificationModal();

        // Pre-fill title with lead name
        setTimeout(() => {
            const titleInput = document.getElementById('notificationTitle');
            if (titleInput && !titleInput.value) {
                titleInput.value = `${leadName} - `;
            }
        }, 100);
    }
};

import { initAIChat, sendChatMessage } from '../js/ai-manager.js';

function formatAIMarkdown(text) {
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

function appendChatMessage(role, content, mailState = false) {
    const chatMessages = document.getElementById('aiChatMessages');
    if (!chatMessages) return;
    const msgDiv = document.createElement('div');
    msgDiv.style.display = 'flex';
    msgDiv.style.gap = '12px';
    msgDiv.style.maxWidth = '85%';
    
    // Benzersiz bir ID oluşturalım (stream için içeriği seçeceğiz)
    const msgId = 'msg-' + Date.now() + Math.floor(Math.random() * 1000);
    
    if (role === 'user') {
        msgDiv.style.alignSelf = 'flex-end';
        msgDiv.style.flexDirection = 'row-reverse';
        msgDiv.innerHTML = `
            <div style="width: 32px; height: 32px; border-radius: 50%; background: #e0e7ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 16px;">👤</span>
            </div>
            <div style="background: #6366f1; color: white; padding: 12px 16px; border-radius: 12px 0 12px 12px; font-size: 14px; line-height: 1.5; box-shadow: 0 2px 4px rgba(99, 102, 241, 0.2);">
                ${content}
            </div>
        `;
        chatMessages.appendChild(msgDiv);
        chatMessages.scrollTop = chatMessages.scrollHeight;
    } else {
        msgDiv.style.alignSelf = 'flex-start';
        
        let mailBtnHtml = '';
        if (mailState) {
            const encodedContent = encodeURIComponent(content).replace(/'/g, "%27");
            mailBtnHtml = `
                <div class="ai-mail-btn-container" style="display: none; margin-top: 8px; border-top: 1px dashed #e2e8f0; padding-top: 8px; justify-content: flex-end;">
                    <button class="ai-send-mail-btn" 
                            style="display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; background: linear-gradient(135deg, #FF6200 0%, #F81373 100%); color: white; border: none; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; transition: all 0.2s; box-shadow: 0 2px 4px rgba(255, 98, 0, 0.15);"
                            onmouseover="this.style.opacity='0.9'" 
                            onmouseout="this.style.opacity='1'"
                            onclick="window.openMailComposerFromAI('${encodedContent}')">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align: middle;">
                            <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path>
                            <polyline points="22,6 12,13 2,6"></polyline>
                        </svg>
                        E-posta Olarak Gönder
                    </button>
                </div>
            `;
        }

        msgDiv.innerHTML = `
            <div style="width: 32px; height: 32px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 16px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px 16px; border-radius: 0 12px 12px 12px; font-size: 14px; color: #334155; line-height: 1.5; box-shadow: 0 1px 2px rgba(0,0,0,0.05); min-width: 250px;">
                <div id="${msgId}"></div>
                ${mailBtnHtml}
            </div>
        `;
        
        chatMessages.appendChild(msgDiv);
        
        const contentContainer = document.getElementById(msgId);
        const formattedHtml = formatAIMarkdown(content);
        
        // Typewriter efekti
        let i = 0;
        let isTag = false;
        let text = "";
        
        function typeWriter() {
            if (i < formattedHtml.length) {
                let char = formattedHtml.charAt(i);
                text += char;
                if (char === '<') isTag = true;
                if (char === '>') isTag = false;
                
                contentContainer.innerHTML = text + (isTag ? "" : '<span style="border-right: 2px solid #6366f1; animation: blink 1s step-end infinite;"></span>');
                i++;
                
                // Kaydırmayı sürekli en altta tut
                if (i % 5 === 0) chatMessages.scrollTop = chatMessages.scrollHeight;
                
                // Tag içindeysek bekleme yapma, metin yazarken kısa bir bekleme yap
                setTimeout(typeWriter, isTag ? 0 : 8);
            } else {
                contentContainer.innerHTML = text; // Yazı imlecini kaldır
                // Butonu görünür yap
                const btnContainer = msgDiv.querySelector('.ai-mail-btn-container');
                if (btnContainer) btnContainer.style.display = 'flex';
                
                chatMessages.scrollTop = chatMessages.scrollHeight;
            }
        }
        
        typeWriter();
    }
}

const initialAIQuestions = [
    "Nasıl bir yol izlemeliyim?",
    "Bu lead'i kazanma ihtimalim sence nedir?",
    "Görüşme geçmişini kısaca özetler misin?",
    "Bana bu müşteri için etkili bir e-posta taslağı yaz",
    "Müşterinin itirazlarını nasıl karşılayabilirim?",
    "Bu sektöre özel nasıl bir değer teklifi sunabilirim?",
    "Bir sonraki aramada hangi konuya odaklanmalıyım?",
    "Müşteriyi ikna etmek için 3 argüman verir misin?",
    "Fiyat itirazı gelirse ne demeliyim?",
    "Rakip firmalardan bahsedilirse nasıl konumlanmalıyım?",
    "Bu firmayla iletişimi hızlandırmak için ne yapabilirim?",
    "Yetkili kişiye kendimi nasıl daha iyi tanıtabilirim?",
    "Bu müşteriye çapraz satış (cross-sell) fırsatı var mı?",
    "Lead neden beklemeye alınmış olabilir?",
    "Reddedilme riskini azaltmak için ne söyleyeyim?"
];

function renderAISuggestions(suggestionsArray) {
    const container = document.getElementById('aiDynamicSuggestions');
    if (!container) return;
    
    container.innerHTML = '';
    if (!suggestionsArray || suggestionsArray.length === 0) {
        container.style.display = 'none';
        return;
    }
    container.style.display = 'flex';
    
    suggestionsArray.forEach(q => {
        const btn = document.createElement('button');
        btn.className = 'ai-quick-reply';
        btn.style.cssText = 'padding: 6px 12px; border-radius: 15px; border: 1px solid #cbd5e1; background: #f8fafc; color: #475569; font-size: 11px; cursor: pointer; transition: all 0.2s; white-space: normal; max-width: 100%; text-align: left; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;';
        btn.textContent = q;
        btn.onclick = () => {
            document.getElementById('aiChatInput').value = q;
            window.sendAIMessage();
        };
        container.appendChild(btn);
    });
}

window.openAIAnalysis = async function(leadId) {
    const lead = leads.find(l => l.id === leadId);
    if (!lead) return;

    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;
    
    modal.classList.add('active');
    document.getElementById('aiAnalysisModalContent')?.classList.remove('ai-sidebar-full');
    
    // Reset UI
    document.getElementById('aiLeadCompanyName').textContent = 'Yükleniyor...';
    document.getElementById('aiLeadManager').textContent = '-';
    document.getElementById('aiLeadPhone').textContent = '-';
    document.getElementById('aiLeadEmail').textContent = '-';
    document.getElementById('aiLeadStatus').textContent = '-';
    document.getElementById('aiLeadRep').textContent = '-';
    document.getElementById('aiLeadLogsList').innerHTML = '<div style="text-align: center; padding: 20px;">Yükleniyor...</div>';
    
    const chatMessages = document.getElementById('aiChatMessages');
    // Recreate the first welcome message explicitly to ensure clean slate
    chatMessages.innerHTML = `
        <div style="display: flex; gap: 10px; max-width: 90%;">
            <div style="width: 28px; height: 28px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 14px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 0 12px 12px 12px; font-size: 13px; color: #334155; line-height: 1.5;">
                National CRM'e Hoş Geldiniz! Ben AI Satış Asistanınız. Yukarıda özetini gördüğünüz lead ile ilgili her türlü soruyu bana sorabilirsiniz.
            </div>
        </div>
    `;
    
    const sendBtn = document.getElementById('aiChatSendBtn');
    const input = document.getElementById('aiChatInput');
    sendBtn.disabled = true;
    input.disabled = true;
    input.value = '';
    input.placeholder = "Veriler yükleniyor, lütfen bekleyin...";

    // Load initial random 5 suggestions
    const shuffled = [...initialAIQuestions].sort(() => 0.5 - Math.random());
    renderAISuggestions(shuffled.slice(0, 5));

    try {
        const { data: leadData, logs } = await initAIChat(lead, currentUser, metricsCache);
        
        // Populate Left Column
        document.getElementById('aiLeadCompanyName').textContent = leadData.websiteData?.companyName || 'İsimsiz Firma';
        document.getElementById('aiLeadManager').textContent = `${leadData.websiteData?.managerFirstName || ''} ${leadData.websiteData?.managerLastName || ''}`;
        document.getElementById('aiLeadPhone').textContent = leadData.websiteData?.phone || 'Yok';
        document.getElementById('aiLeadEmail').textContent = leadData.websiteData?.email || 'Yok';
        document.getElementById('aiLeadRep').textContent = leadData.representativeName || leadData.createdByName || 'Atanmamış';
        
        const formatSource = (src) => {
            if (!src) return 'Bilinmiyor';
            const mapped = { 
                'web_sitesi': 'Web Sitesi', 
                'referans': 'Referans', 
                'soguk_arama': 'Soğuk Arama', 
                'diger': 'Diğer', 
                'sosyal_medya': 'Sosyal Medya',
                'etkinlik_fuar': 'Etkinlik/Fuar',
                'birebir_iletisim': 'Birebir İletişim'
            };
            return mapped[src] || src;
        };
        const cityDist = [leadData.websiteData?.city, leadData.websiteData?.district].filter(Boolean).join(' / ') || '-';
        
        document.getElementById('aiLeadLocation').textContent = cityDist;
        document.getElementById('aiLeadSource').textContent = formatSource(leadData.source);
        
        const descBox = document.getElementById('aiLeadDescriptionBox');
        if (leadData.websiteData?.description) {
            document.getElementById('aiLeadDescription').textContent = leadData.websiteData.description;
            descBox.style.display = 'block';
        } else {
            descBox.style.display = 'none';
        }

        const rejBox = document.getElementById('aiLeadRejectionBox');
        if (leadData.status === 'reddedildi' && leadData.rejectionReason) {
            document.getElementById('aiLeadRejectionReason').textContent = leadData.rejectionReason;
            if(rejBox) rejBox.style.display = 'block';
        } else {
            if(rejBox) rejBox.style.display = 'none';
        }
        
        const statusEl = document.getElementById('aiLeadStatus');
        statusEl.textContent = leadData.status || 'Bilinmiyor';
        if(leadData.status === 'onaylandi') { statusEl.style.background = '#dcfce7'; statusEl.style.color = '#166534'; }
        if(leadData.status === 'reddedildi') { statusEl.style.background = '#fee2e2'; statusEl.style.color = '#991b1b'; }
        
        const logsContainer = document.getElementById('aiLeadLogsList');
        if (logs.length === 0) {
            logsContainer.innerHTML = '<em>Kayıtlı log bulunamadı.</em>';
        } else {
            logsContainer.innerHTML = logs.map(log => {
                const dateStr = log.logDate || (log.createdAt && log.createdAt.toDate ? log.createdAt.toDate().toLocaleString('tr-TR') : '');
                return `<div style="border-left: 2px solid #cbd5e1; padding-left: 10px; margin-bottom: 5px;">
                    <div style="font-weight: 600; color: #334155;">${log.type?.toUpperCase()} <span style="font-weight: normal; color: #94a3b8; font-size: 11px;">${dateStr}</span></div>
                    <div style="color: #64748b;">${log.note}</div>
                </div>`;
            }).join('');
        }
        
        input.disabled = false;
        sendBtn.disabled = false;
        input.placeholder = "Mesajınızı yazın...";
        input.focus();
        
    } catch (error) {
        document.getElementById('aiLeadCompanyName').textContent = 'Hata Oluştu';
        input.placeholder = "Hata oluştu, sohbet başlatılamadı.";
        console.error(error);
    }
};

window.sendAIMessage = async function() {
    const input = document.getElementById('aiChatInput');
    const msg = input.value.trim();
    if (!msg) return;

    // Clear suggestions while processing
    renderAISuggestions([]);

    const sendBtn = document.getElementById('aiChatSendBtn');
    
    input.value = '';
    input.disabled = true;
    sendBtn.disabled = true;
    
    appendChatMessage('user', msg);
    
    const chatMessages = document.getElementById('aiChatMessages');
    const loadingDiv = document.createElement('div');
    loadingDiv.id = 'aiChatTypingIndicator';
    loadingDiv.style.alignSelf = 'flex-start';
    loadingDiv.innerHTML = `
        <div style="display: flex; gap: 12px; max-width: 85%;">
            <div style="width: 32px; height: 32px; border-radius: 50%; background: #f3e8ff; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <span style="font-size: 16px;">🤖</span>
            </div>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px 16px; border-radius: 0 12px 12px 12px; font-size: 14px; color: #94a3b8; font-style: italic; display: flex; align-items: center; gap: 5px;">
                <span class="typing-dot" style="animation: blink 1s infinite; width: 4px; height: 4px; background: #94a3b8; border-radius: 50%;"></span>
                <span class="typing-dot" style="animation: blink 1s infinite 0.2s; width: 4px; height: 4px; background: #94a3b8; border-radius: 50%;"></span>
                <span class="typing-dot" style="animation: blink 1s infinite 0.4s; width: 4px; height: 4px; background: #94a3b8; border-radius: 50%;"></span>
            </div>
        </div>
    `;
    chatMessages.appendChild(loadingDiv);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    
    try {
        const aiData = await sendChatMessage(msg);
        document.getElementById('aiChatTypingIndicator')?.remove();
        
        appendChatMessage('assistant', aiData.content, aiData.mailState);
        
        if (aiData.suggestions && aiData.suggestions.length > 0) {
            renderAISuggestions(aiData.suggestions);
        }
    } catch (err) {
        document.getElementById('aiChatTypingIndicator')?.remove();
        appendChatMessage('assistant', `**Hata:** İletişim kurulamadı (${err.message})`);
    } finally {
        input.disabled = false;
        sendBtn.disabled = false;
        input.focus();
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }
};

async function closeAIAnalysisModal() {
    const modal = document.getElementById('aiAnalysisModal');
    if (!modal) return;
    
    modal.classList.add('ai-modal-closing');
    
    // Wait for animation to finish
    await new Promise(resolve => setTimeout(resolve, 300));
    
    modal.classList.remove('active');
    modal.classList.remove('ai-modal-closing');
    document.getElementById('aiAnalysisModalContent')?.classList.remove('ai-sidebar-full');
}

document.getElementById('closeAiModal')?.addEventListener('click', closeAIAnalysisModal);

// Close on backdrop click
document.getElementById('aiAnalysisModal')?.addEventListener('click', (e) => {
    const modal = document.getElementById('aiAnalysisModal');
    if (e.target === modal) {
        closeAIAnalysisModal();
    }
});

document.getElementById('toggleAiFullscreen')?.addEventListener('click', () => {
    const content = document.getElementById('aiAnalysisModalContent');
    if (content) {
        content.classList.toggle('ai-sidebar-full');
    }
});

// AI Mail Composer Functions
window.openMailComposerFromAI = function(encodedContent) {
    const rawContent = decodeURIComponent(encodedContent);
    const toEmail = document.getElementById('aiLeadEmail')?.textContent?.trim();

    if (!toEmail || toEmail === 'Yok' || toEmail === '') {
        alert('Bu müşterinin geçerli bir e-posta adresi bulunmuyor.');
        return;
    }

    // Check if Gmail is connected
    const uid = getCurrentUserGmailId();
    const connection = uid ? getGmailConnection(uid) : null;
    if (!connection) {
        alert('Lütfen e-posta göndermeden önce sidebar üzerinden Gmail hesabınızı bağlayın.');
        return;
    }

    // Convert raw Markdown text to structured paragraph HTML for the editor
    const paragraphHtmls = rawContent
        .split('\n\n')
        .map(p => p.trim())
        .filter(p => p.length > 0)
        .map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`)
        .join('');

    // Pre-fill content in sessionStorage draft_data
    const draftData = {
        toEmail: toEmail,
        subject: 'National CRM - Bilgilendirme',
        body: `<div><div>Header</div><div>${paragraphHtmls}</div><div>Footer</div></div>`
    };
    sessionStorage.setItem('draft_data', JSON.stringify(draftData));

    // Load iframe
    const modal = document.getElementById('sendMailModal');
    const frame = document.getElementById('sendMailFrame');
    if (modal && frame) {
        frame.src = '/mail/send.html?source=draft&id=ai_temp';
        modal.style.display = 'flex';
        
        // Update subject title in modal
        document.getElementById('sendMailSubject').textContent = `E-posta Gönder: ${toEmail}`;
    }
};

// Register Send Email click handler
document.getElementById('btnSendEmail')?.addEventListener('click', async () => {
    try {
        const sendBtn = document.getElementById('btnSendEmail');
        const frame = document.getElementById('sendMailFrame');
        const frameDoc = frame.contentDocument || frame.contentWindow?.document;
        const emailContent = frameDoc?.getElementById('editableContent');

        if (!emailContent || !emailContent.innerHTML.trim()) {
            alert('Lütfen mesaj içeriği girin.');
            return;
        }

        // Get toEmail and subject from iframe/sessionStorage or hidden inputs
        const draftDataStr = sessionStorage.getItem('draft_data');
        if (!draftDataStr) {
            alert('E-posta gönderim bilgileri bulunamadı.');
            return;
        }
        const draftData = JSON.parse(draftDataStr);
        const toEmail = draftData.toEmail;
        const subject = draftData.subject || 'National CRM - Bilgilendirme';

        sendBtn.disabled = true;
        sendBtn.textContent = 'Gönderiliyor...';

        const cleanedEmailHtml = cleanEmailForSending(frameDoc);
        if (!cleanedEmailHtml) {
            alert('Email içeriği hazırlanamadı.');
            sendBtn.disabled = false;
            sendBtn.textContent = 'Gönder';
            return;
        }

        const currentUserGmailId = getCurrentUserGmailId();
        if (!currentUserGmailId) {
            alert('Kullanıcı kimliği bulunamadı.');
            sendBtn.disabled = false;
            sendBtn.textContent = 'Gönder';
            return;
        }

        const result = await sendEmail(currentUserGmailId, toEmail, subject, cleanedEmailHtml);
        if (result.success) {
            alert('Mesaj başarıyla gönderildi!');
            window.closeSendMailModal();
        }
    } catch (error) {
        console.error('Mesaj gönderme hatası:', error);
        alert('Mesaj gönderilemedi: ' + error.message);
    } finally {
        const sendBtn = document.getElementById('btnSendEmail');
        if (sendBtn) {
            sendBtn.disabled = false;
            sendBtn.textContent = 'Gönder';
        }
    }
});

function cleanEmailForSending(frameDocument) {
  const emailContainer = frameDocument.getElementById('emailContainer');
  if (!emailContainer) return '';

  const clone = emailContainer.cloneNode(true);

  // Remove all block controls
  const blockControls = clone.querySelectorAll('.block-controls');
  blockControls.forEach(control => control.remove());

  // Remove contenteditable attributes
  const editableElements = clone.querySelectorAll('[contenteditable]');
  editableElements.forEach(el => el.removeAttribute('contenteditable'));

  // Remove onfocus, onclick, and other event attributes
  const eventAttributes = ['onfocus', 'onclick', 'onmouseover', 'onmouseout'];
  eventAttributes.forEach(attr => {
    clone.querySelectorAll(`[${attr}]`).forEach(el => el.removeAttribute(attr));
  });

  // Apply inline styles to email-container (root)
  clone.style.cssText = 'max-width:600px;width:100%;background:#fff;border-radius:12px;font-family:Arial,sans-serif;margin:0 auto';

  // Apply inline styles to email-header
  const emailHeader = clone.querySelector('.email-header');
  if (emailHeader) {
    emailHeader.style.cssText = 'background:#FFF2EA;padding:15px 20px 5px;text-align:center';

    // Style header images (logo)
    const headerImages = emailHeader.querySelectorAll('img');
    headerImages.forEach(img => {
      img.style.cssText = 'max-width:130px;height:auto;display:inline-block';
      if (img.src && !img.src.startsWith('http')) {
        img.src = new URL(img.src, window.location.origin).href;
      }
    });

    // Style header links
    const headerLinks = emailHeader.querySelectorAll('a');
    headerLinks.forEach(link => {
      link.style.cssText = 'display:inline-block';
    });
  }

  // Apply inline styles to email-content
  const emailContent = clone.querySelector('.email-content');
  if (emailContent) {
    emailContent.style.cssText = 'padding:5px 20px 15px;background:#FFF2EA;min-height:100px';
  }

  // Handle content-block wrappers
  const contentBlocks = clone.querySelectorAll('.content-block');
  contentBlocks.forEach(block => {
    const parent = block.parentNode;

    if (block.classList.contains('button-block')) {
      const textAlign = block.style.textAlign || 'center';
      const wrapper = document.createElement('div');
      wrapper.style.cssText = `text-align:${textAlign}; margin: 15px 0`;

      while (block.firstChild) {
        wrapper.appendChild(block.firstChild);
      }

      parent.insertBefore(wrapper, block);
      parent.removeChild(block);
    } else {
      while (block.firstChild) {
        parent.insertBefore(block.firstChild, block);
      }
      parent.removeChild(block);
    }
  });

  // Style all paragraphs
  const paragraphs = clone.querySelectorAll('p');
  paragraphs.forEach(p => {
    if (!p.style.color) p.style.color = '#222';
    if (!p.style.fontSize) p.style.fontSize = '15px';
    if (!p.style.lineHeight) p.style.lineHeight = '1.4';
    if (!p.style.margin) p.style.margin = '5px 0';
    if (!p.style.fontFamily) p.style.fontFamily = 'Arial,sans-serif';
  });

  // Style email buttons
  const emailButtons = clone.querySelectorAll('.email-button, a.email-button');
  emailButtons.forEach(btn => {
    if (!btn.style.display) btn.style.display = 'inline-block';
    if (!btn.style.background) btn.style.background = 'linear-gradient(135deg,#FF6200 0%,#F81373 100%)';
    if (!btn.style.color) btn.style.color = '#fff';
    if (!btn.style.textDecoration) btn.style.textDecoration = 'none';
    if (!btn.style.padding) btn.style.padding = '10px 30px';
    if (!btn.style.borderRadius) btn.style.borderRadius = '25px';
    if (!btn.style.fontSize) btn.style.fontSize = '15px';
    if (!btn.style.fontWeight) btn.style.fontWeight = '600';
    if (!btn.style.margin) btn.style.margin = '10px auto';
    if (!btn.style.fontFamily) btn.style.fontFamily = 'Arial,sans-serif';
    btn.removeAttribute('class');
  });

  // Style button blocks
  const buttonBlocks = clone.querySelectorAll('.button-block');
  buttonBlocks.forEach(block => {
    block.style.cssText = 'text-align:center;margin:10px 0';
    block.removeAttribute('class');
  });

  // Style signature blocks
  const signatureBlocks = clone.querySelectorAll('.signature-block');
  signatureBlocks.forEach(block => {
    block.style.cssText = 'margin:15px 0 0;padding:0';
    block.removeAttribute('class');

    const sigParagraphs = block.querySelectorAll('p');
    sigParagraphs.forEach(p => {
      p.style.cssText = 'font-style:italic;color:#444;margin:0 0 8px;font-size:15px;line-height:1.5;font-family:Arial,sans-serif';
    });

    const strong = block.querySelectorAll('strong');
    strong.forEach(s => {
      s.style.cssText = 'color:#FF6200;font-weight:600';
    });
  });

  // Apply inline styles to email-footer
  const emailFooter = clone.querySelector('.email-footer');
  if (emailFooter) {
    emailFooter.style.cssText = 'background:#444;padding:15px;color:#fff;font-family:Arial,sans-serif';

    const footerContent = emailFooter.querySelector('.footer-content');
    if (footerContent) {
      footerContent.style.cssText = 'text-align:center';
    }

    const downloadTitle = emailFooter.querySelector('.download-title');
    if (downloadTitle) {
      downloadTitle.style.cssText = 'color:#fff;font-size:14px;font-weight:600;margin:0 0 8px';
      downloadTitle.removeAttribute('class');
    }

    const appButtons = emailFooter.querySelector('.app-buttons');
    if (appButtons) {
      appButtons.style.cssText = 'text-align:center;margin:0 0 8px';
      appButtons.removeAttribute('class');

      const appButtonLinks = appButtons.querySelectorAll('a');
      appButtonLinks.forEach(link => {
        link.style.cssText = 'display:inline-block;margin:0 3px';
      });

      const appButtonImages = appButtons.querySelectorAll('img');
      appButtonImages.forEach(img => {
        img.style.cssText = 'height:28px;width:auto;display:inline-block';
        if (img.src && !img.src.startsWith('http')) {
          img.src = new URL(img.src, window.location.origin).href;
        }
      });
    }

    const socialWrapper = emailFooter.querySelector('.social-icons-wrapper');
    if (socialWrapper) {
      socialWrapper.style.cssText = 'margin:10px 0 0;padding:10px 0 0;border-top:1px solid #666;text-align:center';
      socialWrapper.removeAttribute('class');
    }

    const socialIcons = emailFooter.querySelector('.social-icons');
    if (socialIcons) {
      socialIcons.style.cssText = 'text-align:center';
      socialIcons.removeAttribute('class');

      const socialItems = socialIcons.querySelectorAll('.social-item');
      socialItems.forEach(item => {
        item.style.cssText = 'display:inline-block;vertical-align:top;color:#fff;width:45px;text-align:center;margin:0 4px;text-decoration:none';
        item.removeAttribute('class');

        const iconBox = item.querySelector('.icon-box');
        if (iconBox) {
          iconBox.style.cssText = 'width:24px;height:24px;margin:0 auto 4px';
          iconBox.removeAttribute('class');

          const icon = iconBox.querySelector('img');
          if (icon) {
            icon.style.cssText = 'max-width:24px;max-height:24px;display:inline-block';
            if (icon.src && !icon.src.startsWith('http')) {
              icon.src = new URL(icon.src, window.location.origin).href;
            }
          }
        }

        const socialText = item.querySelector('.social-text');
        if (socialText) {
          socialText.style.cssText = 'display:block;font-size:10px;color:#ccc';
          socialText.removeAttribute('class');
        }
      });
    }

    const address = emailFooter.querySelector('.address');
    if (address) {
      address.style.cssText = 'font-size:12px;color:#bbb;margin:12px 0 0;line-height:1.5';
      address.removeAttribute('class');
    }

    const unsubscribe = emailFooter.querySelector('.unsubscribe-link');
    if (unsubscribe) {
      unsubscribe.style.cssText = 'margin:10px 0 0;font-size:10px;color:#999';
      unsubscribe.removeAttribute('class');

      const unsubLink = unsubscribe.querySelector('a');
      if (unsubLink) {
        unsubLink.style.cssText = 'color:#999;text-decoration:underline';
      }
    }
  }

  // Remove ALL remaining classes (for email client compatibility)
  clone.querySelectorAll('*').forEach(el => {
    if (el.hasAttribute('class')) {
      el.removeAttribute('class');
    }
  });

  return clone.outerHTML;
}