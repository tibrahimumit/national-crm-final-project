import { getOrganizations } from '../js/organizations.js';
import { sendEmail } from './gmail.js';
import {
  createBulkMailJob,
  updateBulkMailJob,
  deleteBulkMailJob,
  getBulkMailJob,
  getActiveJobs,
  logBulkMailSend,
  checkDuplicates,
  getLastSendDates,
  listenToBulkMailJob
} from './bulk-mail-firebase.js';
import { BulkMailQueue } from './bulk-mail-queue.js';
import { showToast } from '../js/ui-utils.js';
import { getGmailConnection, startGmailAuth, getCurrentUserGmailId } from '../js/gmail-auth.js';
import { auth } from '../js/firebase-config.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';

// Global state
let allOrganizations = [];
let selectedOrganizations = new Set();
let currentJobId = null;
let queue = null;
let unsubscribeListener = null;
let currentUserId = null;
let eventListenersSetup = false; // Flag to track if event listeners are already setup
// Resolved at runtime based on the logged-in user's Firebase UID
let GMAIL_ORG_ID = null;

// DOM Elements
const createMailBtn = document.getElementById('createMailBtn');
const emailBuilderModal = document.getElementById('emailBuilderModal');
const closeEmailBuilderBtn = document.getElementById('closeEmailBuilderBtn');
const cancelEmailBuilderBtn = document.getElementById('cancelEmailBuilderBtn');
const saveEmailContentBtn = document.getElementById('saveEmailContentBtn');
const bulkMailSubject = document.getElementById('bulkMailSubject');
const emailBuilderFrame = document.getElementById('emailBuilderFrame');
const orgSelectionModal = document.getElementById('orgSelectionModal');
const closeModalBtn = document.getElementById('closeModalBtn');
const cancelModalBtn = document.getElementById('cancelModalBtn');
const confirmSelectionBtn = document.getElementById('confirmSelectionBtn');
const organizationsTableBody = document.getElementById('organizationsTableBody');
const selectedOrgsTable = document.getElementById('selectedOrgsTable');
const selectedOrgsSection = document.getElementById('selectedOrgsSection');
const sendBtn = document.getElementById('sendBtn');
const pauseBtn = document.getElementById('pauseBtn');
const stopBtn = document.getElementById('stopBtn');
const retryAllBtn = document.getElementById('retryAllBtn');
const clearBtn = document.getElementById('clearBtn');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const orgCount = document.getElementById('orgCount');
const selectionCount = document.getElementById('selectionCount');
const selectMoreOrgsBtn = document.getElementById('selectMoreOrgsBtn');
const filterName = document.getElementById('filterName');
const filterRepresentative = document.getElementById('filterRepresentative');
const filterEmail = document.getElementById('filterEmail');
const filterPhone = document.getElementById('filterPhone');
const filterSort = document.getElementById('filterSort');
const filterZeroEvents = document.getElementById('filterZeroEvents');
const selectAllBtn = document.getElementById('selectAllBtn');
const deselectAllBtn = document.getElementById('deselectAllBtn');
const resumeModal = document.getElementById('resumeModal');
const confirmResumeBtn = document.getElementById('confirmResumeBtn');
const cancelResumeBtn = document.getElementById('cancelResumeBtn');
const resumeTotalCount = document.getElementById('resumeTotalCount');
const resumeSentCount = document.getElementById('resumeSentCount');
const resumeRemainingCount = document.getElementById('resumeRemainingCount');
const loadingIndicator = document.getElementById('loadingIndicator');
const gmailConnectBox = document.getElementById('gmailConnectBox');
// gmailConnectedBox removed
const createMailBox = document.getElementById('createMailBox');
// btnConnectGmailMain removed

// Store email content
let savedEmailSubject = '';
let savedEmailBody = '';
let selectedAttachments = []; // Array of {name, mimeType, data (base64), size}

// Check Gmail connection status
function checkGmailConnection() {
  const connection = getGmailConnection(GMAIL_ORG_ID);
  return connection !== null;
}

// Update Gmail connection UI
function updateGmailConnectionUI() {
  const isConnected = checkGmailConnection();

  if (isConnected) {
    // Already connected, show create mail box directly
    if (gmailConnectBox) gmailConnectBox.style.display = 'none';
    if (createMailBox) createMailBox.style.display = 'block';
  } else {
    // Show connect box warning, hide create box
    if (gmailConnectBox) gmailConnectBox.style.display = 'block';
    if (createMailBox) createMailBox.style.display = 'none';
  }
}

// Show/hide loading indicator
function showLoading(show) {
  if (loadingIndicator) {
    loadingIndicator.style.display = show ? 'flex' : 'none';
  }
}

// Update organization count display
function updateOrgCountDisplay() {
  const remainingCount = selectedOrgsTable.querySelectorAll('tr').length;
  if (orgCount) {
    orgCount.textContent = `${remainingCount} organizasyon seçildi`;
  }
}

// Format last send date for display
function formatLastSendDate(date) {
  if (!date) return '-';

  const sendDate = new Date(date);
  const today = new Date();

  // Check if today
  if (sendDate.toDateString() === today.toDateString()) {
    const hours = String(sendDate.getHours()).padStart(2, '0');
    const minutes = String(sendDate.getMinutes()).padStart(2, '0');
    return `Bugün ${hours}:${minutes} `;
  }

  // Otherwise format as DD/MM/YYYY
  const day = String(sendDate.getDate()).padStart(2, '0');
  const month = String(sendDate.getMonth() + 1).padStart(2, '0');
  const year = sendDate.getFullYear();
  return `${day} /${month}/${year} `;
}

// Update create mail button text (always "Mail Oluştur")
function updateCreateMailButtonText() {
  createMailBtn.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"></path>
    </svg>
    Mail Oluştur
  `;
}

// Initialize
async function init() {
  try {
    // Reset flags
    sendInProgress = false;
    completionAlertShown = false;

    // Update Gmail connection UI first
    updateGmailConnectionUI();

    // Only show loading and fetch data if Gmail is connected
    const isConnected = checkGmailConnection();

    if (isConnected) {
      // Show loading message only when Gmail is connected
      showLoading(true);

      // Update loading text to be more informative
      const loadingIndicatorText = loadingIndicator?.querySelector('p');
      if (loadingIndicatorText) {
        loadingIndicatorText.textContent = 'Lütfen bekleyin... Organizasyonlar çekiliyor ve ayarlamalar yapılıyor.';
      }

      // Check for active jobs
      await checkForActiveJobs();

      // Load organizations
      await loadOrganizations();

      // Hide loading
      showLoading(false);

      // Reset loading text
      if (loadingIndicatorText) {
        loadingIndicatorText.textContent = 'Yükleniyor...';
      }
    }

    // Setup event listeners (always needed)
    setupEventListeners();

    // Update button text based on saved content
    updateCreateMailButtonText();

  } catch (error) {
    console.error('Error initializing bulk mail:', error);
    showLoading(false);
    alert('Başlatma sırasında bir hata oluştu.');
  }
}

// Check for active jobs
async function checkForActiveJobs() {
  try {
    const activeJobs = await getActiveJobs();

    if (activeJobs.length > 0) {
      const job = activeJobs[0];
      showResumeModal(job);
    }
  } catch (error) {
    console.error('Error checking for active jobs:', error);
    // Silently ignore Firebase index errors - they don't affect functionality
    if (!error.message?.includes('index')) {
      console.error('Unexpected error:', error);
    }
  }
}

// Show resume modal
function showResumeModal(job) {
  resumeTotalCount.textContent = job.totalOrganizations;
  resumeSentCount.textContent = job.sentCount;
  resumeRemainingCount.textContent = job.pendingCount;
  resumeModal.classList.add('active');

  // Setup resume button
  confirmResumeBtn.onclick = async () => {
    resumeModal.classList.remove('active');
    await resumeJob(job.id);
  };

  // Setup cancel button
  cancelResumeBtn.onclick = async () => {
    resumeModal.classList.remove('active');
    // Mark job as cancelled
    await deleteBulkMailJob(job.id);
  };
}

// Resume job
async function resumeJob(jobId) {
  try {
    showLoading(true);

    // Create queue
    queue = new BulkMailQueue(jobId);
    await queue.loadFromFirebase(jobId);

    currentJobId = jobId;

    // Setup listener
    setupJobListener(jobId);

    // Display selected organizations
    const orgs = queue.sendQueue.map(item => ({
      id: item.organizationId,
      companyName: item.organizationName,
      email: item.organizationEmail,
      status: item.status
    }));

    renderSelectedOrganizations(orgs);

    // Show sections
    selectedOrgsSection.style.display = 'block';
    progressSection.style.display = 'block';

    // Setup queue listener
    queue.addListener(handleQueueUpdate);

    // Show buttons (only Stop, no Pause)
    sendBtn.style.display = 'none';
    pauseBtn.style.display = 'none'; // No pause button
    stopBtn.style.display = 'inline-flex';

    // Start processing from where it left off
    sendInProgress = true;
    await queue.processQueue(sendEmailWrapper);

    showLoading(false);
  } catch (error) {
    console.error('Error resuming job:', error);
    alert('Gönderimi devam ettirirken bir hata oluştu.');
    showLoading(false);
  }
}

// Load organizations
async function loadOrganizations() {
  try {
    allOrganizations = await getOrganizations();

    // Load last send dates
    const orgIds = allOrganizations.map(org => org.id);
    const lastSendDates = await getLastSendDates(orgIds);

    // Attach last send dates to organizations
    allOrganizations.forEach(org => {
      org.lastSendDate = lastSendDates.get(org.id) || null;
    });

    renderOrganizationsTable();
  } catch (error) {
    console.error('Error loading organizations:', error);
    alert('Organizasyonlar yüklenirken bir hata oluştu.');
  }
}

// Render organizations table
function renderOrganizationsTable() {
  const filteredOrgs = filterOrganizations();

  organizationsTableBody.innerHTML = '';

  filteredOrgs.forEach(org => {
    const tr = document.createElement('tr');
    tr.dataset.orgId = org.id;

    if (selectedOrganizations.has(org.id)) {
      tr.classList.add('selected');
    }

    tr.innerHTML = `
      <td>${org.companyName || '-'}</td>
      <td>${org.representativeName || '-'}</td>
      <td>${org.email || '-'}</td>
      <td>${org.phone || '-'}</td>
      <td>${formatLastSendDate(org.lastSendDate)}</td>
`;

    // Row click to toggle selection
    tr.addEventListener('click', () => {
      const isSelected = selectedOrganizations.has(org.id);
      toggleOrganization(org.id, !isSelected);
    });

    organizationsTableBody.appendChild(tr);
  });

  updateSelectionCount();
}

// Filter and sort organizations
function filterOrganizations() {
  const nameFilter = filterName.value.toLowerCase();
  const repFilter = filterRepresentative.value.toLowerCase();
  const emailFilter = filterEmail.value.toLowerCase();
  const phoneFilter = filterPhone ? filterPhone.value.toLowerCase() : '';
  const sortFilter = filterSort.value;
  const activityFilter = document.getElementById('filterActivity')?.value || 'all';
  const lastSendFilter = document.getElementById('filterLastSend')?.value || 'all';

  let filtered = allOrganizations.filter(org => {
    const matchesName = !nameFilter || (org.companyName || '').toLowerCase().includes(nameFilter);
    const matchesRep = !repFilter || (org.representativeName || '').toLowerCase().includes(repFilter);
    const matchesEmail = !emailFilter || (org.email || '').toLowerCase().includes(emailFilter);
    const matchesPhone = !phoneFilter || (org.phone || '').toLowerCase().includes(phoneFilter);



    // Last send date filter
    let matchesLastSend = true;
    if (lastSendFilter !== 'all') {
      const now = Date.now();
      if (lastSendFilter === 'never') {
        matchesLastSend = !org.lastSendDate;
      } else if (lastSendFilter === 'today') {
        if (org.lastSendDate) {
          const sendDate = new Date(org.lastSendDate);
          const today = new Date();
          matchesLastSend = sendDate.toDateString() === today.toDateString();
        } else {
          matchesLastSend = false;
        }
      } else if (lastSendFilter === 'week') {
        if (org.lastSendDate) {
          const daysSince = (now - new Date(org.lastSendDate).getTime()) / (1000 * 60 * 60 * 24);
          matchesLastSend = daysSince <= 7;
        } else {
          matchesLastSend = false;
        }
      } else if (lastSendFilter === 'month') {
        if (org.lastSendDate) {
          const daysSince = (now - new Date(org.lastSendDate).getTime()) / (1000 * 60 * 60 * 24);
          matchesLastSend = daysSince <= 30;
        } else {
          matchesLastSend = false;
        }
      }
    }

    return matchesName && matchesRep && matchesEmail && matchesPhone && matchesLastSend;
  });

  // Sorting
  if (sortFilter !== 'all') {
    filtered.sort((a, b) => {
      if (sortFilter === 'name-asc') {
        return (a.companyName || '').localeCompare(b.companyName || '');
      } else if (sortFilter === 'name-desc') {
        return (b.companyName || '').localeCompare(a.companyName || '');
      } else if (sortFilter === 'rep-asc') {
        return (a.representativeName || '').localeCompare(b.representativeName || '');
      } else if (sortFilter === 'rep-desc') {
        return (b.representativeName || '').localeCompare(a.representativeName || '');
      } else if (sortFilter === 'email-asc') {
        return (a.email || '').localeCompare(b.email || '');
      } else if (sortFilter === 'email-desc') {
        return (b.email || '').localeCompare(a.email || '');

      } else if (sortFilter === 'lastsend-recent') {
        // Most recent first (nulls last)
        if (!a.lastSendDate && !b.lastSendDate) return 0;
        if (!a.lastSendDate) return 1;
        if (!b.lastSendDate) return -1;
        return new Date(b.lastSendDate) - new Date(a.lastSendDate);
      } else if (sortFilter === 'lastsend-old') {
        // Oldest first (nulls last)
        if (!a.lastSendDate && !b.lastSendDate) return 0;
        if (!a.lastSendDate) return 1;
        if (!b.lastSendDate) return -1;
        return new Date(a.lastSendDate) - new Date(b.lastSendDate);
      } else if (sortFilter === 'lastsend-never') {
        // Never sent first
        if (!a.lastSendDate && !b.lastSendDate) return 0;
        if (!a.lastSendDate) return -1;
        if (!b.lastSendDate) return 1;
        return 0;
      }
      return 0;
    });
  }

  return filtered;
}

// Toggle organization selection
function toggleOrganization(orgId, selected) {
  if (selected) {
    selectedOrganizations.add(orgId);
  } else {
    selectedOrganizations.delete(orgId);

    // Remove from selected organizations table if it exists
    const selectedRow = selectedOrgsTable.querySelector(`tr[data-org-id="${orgId}"]`);
    if (selectedRow) {
      selectedRow.remove();

      // Update count
      const remainingCount = selectedOrgsTable.querySelectorAll('tr').length;
      orgCount.textContent = `${remainingCount} organizasyon seçildi`;

      // Hide section if no organizations left
      if (remainingCount === 0) {
        selectedOrgsSection.style.display = 'none';
      }
    }
  }

  // Update row styling in modal
  const row = organizationsTableBody.querySelector(`tr[data-org-id="${orgId}"]`);
  if (row) {
    if (selected) {
      row.classList.add('selected');
    } else {
      row.classList.remove('selected');
    }
  }

  updateSelectionCount();
}

// Update selection count
function updateSelectionCount() {
  selectionCount.textContent = `${selectedOrganizations.size} organizasyon seçildi`;

}

// Remove organization from selection
function removeOrganizationFromSelection(orgId) {
  // Remove from selectedOrganizations Set
  selectedOrganizations.delete(orgId);

  // Remove from table
  const row = selectedOrgsTable.querySelector(`tr[data - org - id= "${orgId}"]`);
  if (row) {
    row.remove();
  }

  // Update count
  const remainingCount = selectedOrgsTable.querySelectorAll('tr').length;
  orgCount.textContent = `${remainingCount} organizasyon seçildi`;

  // Update row in organization selection modal if it's open
  const modalRow = document.querySelector(`tr[data-org-id="${orgId}"]`);
  if (modalRow) {
    modalRow.classList.remove('selected');
  }

  // Hide section if no organizations left
  if (remainingCount === 0) {
    selectedOrgsSection.style.display = 'none';
  }

  // Update selection count in modal
  updateSelectionCount();
}

// Render selected organizations
function renderSelectedOrganizations(orgs) {
  selectedOrgsTable.innerHTML = '';

  orgs.forEach(org => {
    const tr = document.createElement('tr');
    tr.dataset.orgId = org.id;

    const statusClass = `status-${org.status || 'pending'}`;
    let statusText = 'Gönderilmedi';

    switch (org.status) {
      case 'sending':
        statusText = 'Gönderiliyor';
        break;
      case 'sent':
        statusText = '✅ Gönderildi';
        break;
      case 'failed':
        statusText = '❌ Hata';
        break;
    }

    tr.innerHTML = `
      <td>${org.companyName}</td>
      <td>${org.representativeName || '-'}</td>
      <td>${org.email}</td>
      <td>${org.phone || '-'}</td>
      <td>
        <span class="status-badge ${statusClass}">${statusText}</span>
        ${org.status === 'failed' ? `<button class="btn-retry" onclick="window.retryOne('${org.id}')">Yeniden Dene</button>` : ''}
      </td>
      <td>${formatLastSendDate(org.lastSendDate)}</td>
      <td>
        <button class="btn-remove-org" data-org-id="${org.id}" style="padding: 4px 8px; font-size: 12px; background-color: #dc3545; color: white; border: none; border-radius: 4px; cursor: pointer;">
          Kaldır
        </button>
      </td>
`;

    // Add event listener for remove button
    const removeBtn = tr.querySelector('.btn-remove-org');
    if (removeBtn) {
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeOrganizationFromSelection(org.id);
      });
    }

    selectedOrgsTable.appendChild(tr);
  });

  orgCount.textContent = `${orgs.length} organizasyon seçildi`;
  selectedOrgsSection.style.display = 'block';
}

// Clean email HTML for sending (remove controls, apply inline styles)
function cleanEmailForSending(frameDocument) {
  // Clone the email container to avoid modifying the original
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

    // Style footer content
    const footerContent = emailFooter.querySelector('.footer-content');
    if (footerContent) {
      footerContent.style.cssText = 'text-align:center';
    }

    // Style download title
    const downloadTitle = emailFooter.querySelector('.download-title');
    if (downloadTitle) {
      downloadTitle.style.cssText = 'color:#fff;font-size:14px;font-weight:600;margin:0 0 8px';
      downloadTitle.removeAttribute('class');
    }

    // Style app buttons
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

    // Style social icons wrapper
    const socialWrapper = emailFooter.querySelector('.social-icons-wrapper');
    if (socialWrapper) {
      socialWrapper.style.cssText = 'margin:10px 0 0;padding:10px 0 0;border-top:1px solid #666;text-align:center';
      socialWrapper.removeAttribute('class');
    }

    // Style social icons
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

    // Style address
    const address = emailFooter.querySelector('.address');
    if (address) {
      address.style.cssText = 'font-size:12px;color:#bbb;margin:12px 0 0;line-height:1.5';
      address.removeAttribute('class');
    }

    // Style unsubscribe link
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

// Get email body from iframe
function getEmailBody() {
  try {
    const frame = emailBuilderFrame.contentDocument || emailBuilderFrame.contentWindow.document;

    if (!frame) {
      throw new Error('Email frame bulunamadı');
    }

    // Use cleanEmailForSending to get properly formatted HTML with inline styles
    const cleanedHTML = cleanEmailForSending(frame);

    if (!cleanedHTML) {
      throw new Error('Email içeriği bulunamadı');
    }

    return cleanedHTML;
  } catch (error) {
    console.error('Error getting email body:', error);
    throw new Error('Email içeriği alınamadı. Lütfen sayfayı yenileyin.');
  }
}

// Validate email content
function validateEmailContent() {
  const subject = bulkMailSubject.value.trim();

  if (!subject) {
    alert('Lütfen mail konusu girin.');
    return false;
  }

  try {
    const body = getEmailBody();
    if (!body || body.trim() === '') {
      alert('Lütfen mail içeriği oluşturun.');
      return false;
    }
  } catch (error) {
    alert('Email içeriği alınamadı. Lütfen sayfayı yenileyin.');
    return false;
  }

  return true;
}

// Validate form
function validateForm() {
  if (!savedEmailSubject || !savedEmailBody) {
    alert('Lütfen önce mail içeriğini oluşturun.');
    return false;
  }

  if (selectedOrganizations.size === 0) {
    alert('Lütfen en az bir organizasyon seçin.');
    return false;
  }

  return true;
}

// Send emails
async function sendEmails() {
  try {
    console.log('📧 sendEmails() çağrıldı (YENİ gönderim başlatılıyor - confirm sorusu çıkabilir)');

    // Guard clause: Prevent multiple simultaneous sends
    if (sendInProgress) {
      console.warn('⚠️ Send already in progress, ignoring duplicate call');
      return;
    }

    sendInProgress = true;

    // Disable button immediately to prevent double clicks
    sendBtn.disabled = true;

    if (!validateForm()) {
      sendBtn.disabled = false;
      sendInProgress = false;
      return;
    }

    // Check Gmail connection first
    try {
      const { getGmailApiClient } = await import('../js/gmail-auth.js');
      await getGmailApiClient(GMAIL_ORG_ID);
    } catch (error) {
      alert('Gmail bağlantısı bulunamadı. Lütfen önce Gmail hesabınızı bağlayın.\n\nAna sayfadan Gmail ile giriş yapabilirsiniz.');
      showLoading(false);
      sendBtn.disabled = false;
      sendInProgress = false;
      return;
    }

    const subject = savedEmailSubject;
    const messageBody = savedEmailBody;

    // Get selected organizations data
    const selectedOrgs = allOrganizations.filter(org =>
      selectedOrganizations.has(org.id)
    );

    // Validate email addresses
    const validOrgs = selectedOrgs.filter(org => org.email && org.email.includes('@'));

    if (validOrgs.length === 0) {
      alert('Geçerli e-posta adresi olan organizasyon bulunamadı.');
      showLoading(false);
      sendBtn.disabled = false;
      sendInProgress = false;
      return;
    }

    // Check for organizations sent to in last 24 hours
    const recentlySent = validOrgs.filter(org => {
      if (!org.lastSendDate) return false;
      const hoursSinceLastSend = (Date.now() - new Date(org.lastSendDate).getTime()) / (1000 * 60 * 60);
      return hoursSinceLastSend < 24;
    });

    if (recentlySent.length > 0) {
      const maxOrgNames = 5;
      const orgNames = recentlySent.slice(0, maxOrgNames).map(o => o.companyName).join('\n');
      const moreCount = recentlySent.length > maxOrgNames ? `\n... ve ${recentlySent.length - maxOrgNames} firma daha` : '';

      const confirmSend = confirm(
        `Şu ${recentlySent.length} organizasyona son 24 saatte mail gönderilmiş: \n\n${orgNames}${moreCount} \n\nYine de göndermek istiyor musunuz ? `
      );

      if (!confirmSend) {
        showLoading(false);
        sendBtn.disabled = false;
        sendInProgress = false;
        return;
      }
    }

    if (validOrgs.length < selectedOrgs.length) {
      const confirmSend = confirm(
        `${selectedOrgs.length - validOrgs.length} organizasyonun geçerli e - posta adresi yok. ` +
        `${validOrgs.length} organizasyona gönderim yapılacak.Devam etmek istiyor musunuz ? `
      );

      if (!confirmSend) {
        showLoading(false);
        sendBtn.disabled = false;
        sendInProgress = false;
        return;
      }
    }

    // Create send queue
    const sendQueue = validOrgs.map(org => ({
      organizationId: org.id,
      organizationName: org.companyName,
      organizationEmail: org.email,
      status: 'pending',
      sentAt: null,
      error: null,
      retryCount: 0
    }));

    // Create job
    const jobData = {
      subject: subject,
      messageBody: messageBody,
      selectedOrganizationIds: validOrgs.map(org => org.id),
      totalOrganizations: validOrgs.length,
      sendQueue: sendQueue
    };

    currentJobId = await createBulkMailJob(jobData);
    console.log('Bulk mail job created:', currentJobId);

    // Reset and create new queue
    queue = null; // Clear old queue
    queue = new BulkMailQueue(currentJobId);
    await queue.loadFromFirebase(currentJobId);

    // Setup listener
    setupJobListener(currentJobId);

    // Show toast notification
    showToast('Gönderime başlandı, lütfen bekleyin...', 'info');

    // Render selected organizations
    renderSelectedOrganizations(validOrgs.map(org => ({
      id: org.id,
      companyName: org.companyName,
      representativeName: org.representativeName,
      email: org.email,
      phone: org.phone,
      lastSendDate: org.lastSendDate,
      status: 'pending'
    })));

    // Show progress section
    progressSection.style.display = 'block';

    // Update button states BEFORE starting queue
    sendBtn.style.display = 'none';
    pauseBtn.style.display = 'none'; // Pause removed - only Stop available
    stopBtn.style.display = 'inline-flex';

    // Clear any existing listeners to prevent duplicates
    if (queue && queue.listeners) {
      queue.listeners = [];
    }

    // Setup queue listener
    queue.addListener(handleQueueUpdate);

    // Start processing
    await queue.processQueue(sendEmailWrapper);

    showLoading(false);

  } catch (error) {
    console.error('Error sending emails:', error);
    alert('Mail gönderimi sırasında bir hata oluştu: ' + error.message);
    showLoading(false);
    sendBtn.disabled = false; // Re-enable on error
    sendInProgress = false; // Reset flag
  } finally {
    // Always reset the flag when function exits
    sendInProgress = false;
  }
}

// ─── Attachment helpers ────────────────────────────────────────────────────

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result.split(',')[1]; // strip "data:...;base64," prefix
      resolve({ name: file.name, mimeType: file.type || 'application/octet-stream', data: base64, size: file.size });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function renderBulkAttachmentList() {
  const list = document.getElementById('bulkAttachmentList');
  if (!list) return;
  list.innerHTML = '';
  selectedAttachments.forEach((att, idx) => {
    const chip = document.createElement('div');
    chip.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 12px;background:#f5f5f5;border:1px solid #e0e0e0;border-radius:20px;font-size:13px;color:#333;';
    chip.innerHTML = `<span>📎 ${att.name} <span style="color:#999;">(${formatFileSize(att.size)})</span></span><button data-idx="${idx}" style="background:none;border:none;cursor:pointer;color:#aaa;font-size:16px;line-height:1;padding:0 0 0 4px;" title="Kaldır">&times;</button>`;
    chip.querySelector('button').addEventListener('click', () => {
      selectedAttachments.splice(idx, 1);
      renderBulkAttachmentList();
    });
    list.appendChild(chip);
  });
}

// ──────────────────────────────────────────────────────────────────────────

// Replace placeholders in email content with organization data
function replacePlaceholders(text, organization) {
  if (!text || !organization) return text;

  let result = text;

  // Get representative name parts (first name and last name)
  const representativeName = organization.representativeName || '';
  const nameParts = representativeName.trim().split(/\s+/);
  const firstName = nameParts[0] || '';
  const lastName = nameParts.slice(1).join(' ') || '';

  // Define all available placeholders
  const placeholders = {
    '{{organization_name}}': organization.companyName || '',
    '{{representative_name}}': representativeName,
    '{{representative_first_name}}': firstName,
    '{{representative_last_name}}': lastName,
    '{{email}}': organization.email || ''
  };

  // Replace all placeholders (case-insensitive)
  Object.keys(placeholders).forEach(placeholder => {
    const regex = new RegExp(placeholder.replace(/[{}]/g, '\\$&'), 'gi');
    result = result.replace(regex, placeholders[placeholder]);
  });

  return result;
}

// Send email wrapper
async function sendEmailWrapper(queueItem, jobData) {
  try {
    // Get the full organization data
    const organization = allOrganizations.find(org => org.id === queueItem.organizationId);

    if (!organization) {
      throw new Error('Organizasyon bulunamadı');
    }

    // Replace placeholders in subject and body
    const personalizedSubject = replacePlaceholders(jobData.subject, organization);
    const personalizedBody = replacePlaceholders(jobData.messageBody, organization);

    const result = await sendEmail(
      GMAIL_ORG_ID, // Use default Gmail connection for all bulk emails
      queueItem.organizationEmail,
      personalizedSubject,
      personalizedBody,
      selectedAttachments
    );

    return {
      id: result.messageId,
      threadId: result.threadId
    };
  } catch (error) {
    throw error;
  }
}

// Track if completion alert has been shown
let completionAlertShown = false;

// Track if send is in progress (to prevent double sends)
let sendInProgress = false;

// Handle queue updates
function handleQueueUpdate(queueData) {
  console.log('Queue update:', queueData);
  const { sentCount, totalOrganizations, failedCount } = queueData;

  // Update progress text
  progressText.textContent = `${sentCount} / ${totalOrganizations} gönderildi`;

  // Calculate progress percentage
  const percentage = totalOrganizations > 0 ? (sentCount / totalOrganizations) * 100 : 0;
  progressFill.style.width = `${percentage}%`;

  // Only show text inside bar if progress > 10%, otherwise show outside
  if (percentage > 10) {
    progressFill.textContent = `${sentCount} / ${totalOrganizations} gönderildi`;
  } else {
    progressFill.textContent = '';
  }

  // Update table rows
  queueData.sendQueue.forEach(item => {
    updateRowStatus(item.organizationId, item.status, item.error);
  });

  // Update button states
  if (queueData.status === 'completed' && !completionAlertShown) {
    completionAlertShown = true; // Prevent multiple alerts
    sendInProgress = false; // Reset flag when completed

    sendBtn.style.display = 'inline-flex';
    sendBtn.textContent = 'Gönder';
    pauseBtn.style.display = 'none'; // Always hide pause button
    stopBtn.style.display = 'none';

    // Clear selection and reset after completion, then show alert
    setTimeout(async () => {
      clearAllList();
      progressSection.style.display = 'none';
      completionAlertShown = false; // Reset for next send
      sendBtn.disabled = false; // Re-enable button

      // Reset subject line so user starts fresh next time
      savedEmailSubject = '';
      savedEmailBody = '';
      if (bulkMailSubject) bulkMailSubject.value = '';

      // Re-fetch organizations so last send dates are updated
      await loadOrganizations();

      // Show completion message AFTER clearing
      if (queueData.sentCount === queueData.totalOrganizations) {
        alert('✅ Tüm mailler başarıyla gönderildi!');
      } else if (queueData.sentCount > 0) {
        alert(`⚠️ Gönderim tamamlandı!\n\n✅ Başarılı: ${queueData.sentCount}\n❌ Başarısız: ${queueData.failedCount}\n📊 Toplam: ${queueData.totalOrganizations}`);
      } else {
        alert('❌ Hiçbir mail gönderilemedi. Lütfen hataları kontrol edin.');
      }
    }, 1500);
  }

  // Paused status removed - only Stop is available now

  // Show retry button if there are failed items
  if (queueData.failedCount > 0) {
    retryAllBtn.style.display = 'inline-flex';
  } else {
    retryAllBtn.style.display = 'none';
  }
}

// Update row status
function updateRowStatus(organizationId, status, error) {
  const row = selectedOrgsTable.querySelector(`tr[data-org-id="${organizationId}"]`);
  if (!row) return;

  // Get the status cell (5th column: Firma Adı, Temsilci Adı, E-posta, Telefon, Durum)
  const statusCell = row.querySelector('td:nth-child(5)');
  if (!statusCell) return;

  const statusClass = `status-${status}`;
  let statusText = 'Gönderilmedi';

  switch (status) {
    case 'sending':
      statusText = 'Gönderiliyor';
      break;
    case 'sent':
      statusText = '✅ Gönderildi';
      // Animate success
      setTimeout(() => {
        animateSuccessRow(organizationId);
      }, 1000);
      break;
    case 'failed':
      statusText = `❌ Hata${error ? ': ' + error : ''}`;
      break;
  }

  statusCell.innerHTML = `
    <span class="status-badge ${statusClass}">${statusText}</span>
    ${status === 'failed' ? `<button class="btn-retry" onclick="window.retryOne('${organizationId}')">Yeniden Dene</button>` : ''}
  `;
}

// Animate success row with progress bar
function animateSuccessRow(organizationId) {
  const row = selectedOrgsTable.querySelector(`tr[data-org-id="${organizationId}"]`);
  if (!row) return;

  // Check if already animating to prevent duplicate animations
  if (row.dataset.animating === 'true') return;
  row.dataset.animating = 'true';

  // Create progress bar overlay
  const progressOverlay = document.createElement('div');
  progressOverlay.style.cssText = `
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: linear-gradient(90deg, #4CAF50 0%, #81C784 100%);
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: white;
    font-weight: 600;
    font-size: 14px;
    animation: slideProgress 1.5s ease-out forwards;
  `;
  progressOverlay.textContent = '✅ Gönderildi';

  // Make row position relative
  row.style.position = 'relative';

  // Add progress overlay
  row.appendChild(progressOverlay);

  // Fade out and remove after animation
  setTimeout(() => {
    progressOverlay.style.animation = 'fadeOut 0.5s forwards';
    setTimeout(() => {
      row.remove();
      // Update org count display
      updateOrgCountDisplay();
    }, 500);
  }, 1500);
}

// Pause and Resume functions removed - only Stop is available now

// Retry one
window.retryOne = async function (organizationId) {
  try {
    if (!queue) return;

    const item = queue.sendQueue.find(i => i.organizationId === organizationId);
    if (!item) return;

    if (item.retryCount >= queue.maxRetries) {
      alert('Maksimum deneme sayısına ulaşıldı.');
      return;
    }

    showLoading(true);
    item.status = 'pending';
    await queue.processSingleItem(item);
    showLoading(false);
  } catch (error) {
    console.error('Error retrying:', error);
    alert('Yeniden deneme sırasında bir hata oluştu.');
    showLoading(false);
  }
};

// Retry all failed
async function retryAllFailed() {
  try {
    if (!queue) return;

    const confirmRetry = confirm('Tüm başarısız gönderimleri yeniden denemek istiyor musunuz?');
    if (!confirmRetry) return;

    showLoading(true);
    await queue.retryAllFailed();
    await queue.resume();
    showLoading(false);

    sendBtn.style.display = 'none';
    pauseBtn.style.display = 'inline-flex';
  } catch (error) {
    console.error('Error retrying all:', error);
    alert('Yeniden deneme sırasında bir hata oluştu.');
    showLoading(false);
  }
}

// Clear all list
async function clearAllList(skipJobDeletion = false) {
  try {
    // Pause queue if running (only if job not already deleted)
    if (queue && !skipJobDeletion) {
      try {
        await queue.pause();
      } catch (error) {
        console.log('Queue pause failed (job may be deleted):', error.message);
      }
    }

    // Unsubscribe from listener
    if (unsubscribeListener) {
      unsubscribeListener();
      unsubscribeListener = null;
    }

    // Delete job (only if not already deleted)
    if (currentJobId && !skipJobDeletion) {
      try {
        await deleteBulkMailJob(currentJobId);
      } catch (error) {
        console.log('Job deletion failed (may already be deleted):', error.message);
      }
    }

    // Reset state
    selectedOrganizations.clear();
    currentJobId = null;
    queue = null;
    savedEmailSubject = '';
    savedEmailBody = '';
    selectedAttachments = [];
    sendInProgress = false; // Reset flag
    completionAlertShown = false; // Reset alert flag

    // Reset UI
    selectedOrgsTable.innerHTML = '';
    selectedOrgsSection.style.display = 'none';
    progressSection.style.display = 'none';
    progressFill.style.width = '0%';
    progressText.textContent = '0 / 0 gönderildi';
    sendBtn.style.display = 'inline-flex';
    sendBtn.textContent = 'Gönder';
    sendBtn.onclick = sendEmails;
    pauseBtn.style.display = 'none'; // Always hide pause button
    stopBtn.style.display = 'none'; // Hide stop button too
    retryAllBtn.style.display = 'none';
    renderBulkAttachmentList();

    // Update button text
    updateCreateMailButtonText();

    alert('Liste temizlendi.');
  } catch (error) {
    console.error('Error clearing list:', error);
    alert('Liste temizlenirken bir hata oluştu.');
  }
}

// Reset bulk mail after completion
async function resetBulkMail() {
  try {
    // Unsubscribe from listener
    if (unsubscribeListener) {
      unsubscribeListener();
      unsubscribeListener = null;
    }

    // Delete job
    if (currentJobId) {
      await deleteBulkMailJob(currentJobId);
    }

    // Reset state
    selectedOrganizations.clear();
    currentJobId = null;
    queue = null;
    savedEmailSubject = '';
    savedEmailBody = '';
    selectedAttachments = [];
    sendInProgress = false; // Reset flag
    completionAlertShown = false; // Reset alert flag

    // Reset UI
    selectedOrgsTable.innerHTML = '';
    selectedOrgsSection.style.display = 'none';
    progressSection.style.display = 'none';
    progressFill.style.width = '0%';
    progressText.textContent = '0 / 0 gönderildi';
    createMailBox.style.display = 'block';
    sendBtn.style.display = 'inline-flex';
    sendBtn.textContent = 'Gönder';
    sendBtn.onclick = sendEmails;
    sendBtn.disabled = false; // Enable button
    pauseBtn.style.display = 'none'; // Always hide pause button
    stopBtn.style.display = 'none'; // Hide stop button too
    retryAllBtn.style.display = 'none';

    // Update button text
    updateCreateMailButtonText();

    console.log('Bulk mail reset completed');
  } catch (error) {
    console.error('Error resetting bulk mail:', error);
  }
}

// Setup job listener
function setupJobListener(jobId) {
  // Unsubscribe previous listener
  if (unsubscribeListener) {
    unsubscribeListener();
  }

  unsubscribeListener = listenToBulkMailJob(jobId, (jobData) => {
    console.log('Job updated:', jobData);
    // The queue listener will handle UI updates
  });
}

// Track which area was last focused: 'subject' or 'content'
let lastFocusedArea = 'content'; // default: mail content (iframe)
let subjectFocusListenerAdded = false;

// Setup placeholder buttons
function setupPlaceholderButtons() {
  // Track focus on subject textarea (only add listener once)
  if (bulkMailSubject && !subjectFocusListenerAdded) {
    subjectFocusListenerAdded = true;
    bulkMailSubject.addEventListener('focus', () => {
      lastFocusedArea = 'subject';
    });
    bulkMailSubject.addEventListener('blur', () => {
      // Keep 'subject' for a short window so clicking a button right after still works
      setTimeout(() => {
        if (lastFocusedArea === 'subject') {
          lastFocusedArea = 'content';
        }
      }, 300);
    });
  }


  const placeholderButtons = document.querySelectorAll('.placeholder-btn');

  placeholderButtons.forEach(btn => {
    // Remove old listeners (if any)
    const newBtn = btn.cloneNode(true);
    btn.parentNode.replaceChild(newBtn, btn);

    // Add hover effects
    newBtn.addEventListener('mouseenter', () => {
      newBtn.style.background = '#FF6200';
      newBtn.style.color = 'white';
      newBtn.style.transform = 'translateY(-2px)';
      newBtn.style.boxShadow = '0 4px 8px rgba(255, 98, 0, 0.3)';
    });

    newBtn.addEventListener('mouseleave', () => {
      newBtn.style.background = 'white';
      newBtn.style.color = '#FF6200';
      newBtn.style.transform = 'translateY(0)';
      newBtn.style.boxShadow = 'none';
    });

    // Add click event to insert placeholder
    newBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const placeholder = newBtn.dataset.placeholder;

      if (lastFocusedArea === 'subject') {
        // Insert into subject field at cursor position
        const subject = bulkMailSubject;
        const start = subject.selectionStart;
        const end = subject.selectionEnd;
        const text = subject.value;

        subject.value = text.substring(0, start) + placeholder + text.substring(end);

        // Move cursor after inserted placeholder
        subject.selectionStart = subject.selectionEnd = start + placeholder.length;
        subject.focus();
        lastFocusedArea = 'subject'; // keep focus state after re-focus
      } else {
        // Send message to iframe to insert into email body
        const frame = emailBuilderFrame.contentWindow;
        if (frame) {
          try {
            frame.postMessage({
              type: 'INSERT_PLACEHOLDER',
              placeholder: placeholder
            }, '*');
          } catch (error) {
            console.log('Could not send message to iframe:', error);
          }
        }
      }

      // Visual feedback
      newBtn.style.background = '#4CAF50';
      newBtn.style.color = 'white';
      setTimeout(() => {
        newBtn.style.background = 'white';
        newBtn.style.color = '#FF6200';
      }, 200);
    });
  });
}

// Setup event listeners
function setupEventListeners() {
  // Skip if already setup to prevent duplicate event listeners
  if (eventListenersSetup) {
    console.log('Event listeners already setup, skipping...');
    return;
  }

  console.log('Setting up event listeners...');
  eventListenersSetup = true;

  // Open email builder modal
  createMailBtn.addEventListener('click', () => {
    emailBuilderModal.style.display = 'flex';
    emailBuilderFrame.src = 'send.html';

    // If email content already exists, populate the subject field
    if (savedEmailSubject) {
      bulkMailSubject.value = savedEmailSubject;
    }

    // Setup placeholder buttons after modal is shown
    setTimeout(() => {
      setupPlaceholderButtons();
    }, 100);
  });

  // Close email builder modal
  closeEmailBuilderBtn.addEventListener('click', () => {
    emailBuilderModal.style.display = 'none';
    emailBuilderFrame.src = '';
  });

  cancelEmailBuilderBtn.addEventListener('click', () => {
    emailBuilderModal.style.display = 'none';
    emailBuilderFrame.src = '';
  });

  // Attachment file picker
  const bulkAttachmentInput = document.getElementById('bulkAttachmentInput');
  const bulkAddAttachmentBtn = document.getElementById('bulkAddAttachmentBtn');
  if (bulkAddAttachmentBtn && bulkAttachmentInput) {
    bulkAddAttachmentBtn.addEventListener('click', () => bulkAttachmentInput.click());
    bulkAttachmentInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files);
      for (const file of files) {
        if (file.size > 25 * 1024 * 1024) {
          alert(`"${file.name}" dosyası 25MB sınırını aşıyor ve eklenemedi.`);
          continue;
        }
        const att = await readFileAsBase64(file);
        selectedAttachments.push(att);
      }
      renderBulkAttachmentList();
      bulkAttachmentInput.value = '';
    });
  }

  // Close modal on background click
  emailBuilderModal.addEventListener('click', (e) => {
    if (e.target.id === 'emailBuilderModal') {
      emailBuilderModal.style.display = 'none';
      emailBuilderFrame.src = '';
    }
  });

  // Save email content and open organization selection
  saveEmailContentBtn.addEventListener('click', () => {
    if (!validateEmailContent()) {
      return;
    }

    // Save email content
    savedEmailSubject = bulkMailSubject.value.trim();
    savedEmailBody = getEmailBody();

    // Update createMailBtn text
    updateCreateMailButtonText();

    // Close email builder modal
    emailBuilderModal.style.display = 'none';

    // Open organization selection modal
    orgSelectionModal.classList.add('active');
    renderOrganizationsTable();
  });

  // Close modal
  closeModalBtn.addEventListener('click', () => {
    orgSelectionModal.classList.remove('active');
  });

  cancelModalBtn.addEventListener('click', () => {
    orgSelectionModal.classList.remove('active');
  });

  // Click outside to close
  orgSelectionModal.addEventListener('click', (e) => {
    if (e.target === orgSelectionModal) {
      orgSelectionModal.classList.remove('active');
    }
  });

  // Confirm selection
  confirmSelectionBtn.addEventListener('click', () => {
    const selectedOrgs = allOrganizations.filter(org =>
      selectedOrganizations.has(org.id)
    );

    renderSelectedOrganizations(selectedOrgs.map(org => ({
      id: org.id,
      companyName: org.companyName,
      representativeName: org.representativeName,
      email: org.email,
      phone: org.phone,
      lastSendDate: org.lastSendDate,
      status: 'pending'
    })));

    orgSelectionModal.classList.remove('active');
  });

  // Select more organizations button
  if (selectMoreOrgsBtn) {
    selectMoreOrgsBtn.addEventListener('click', () => {
      orgSelectionModal.classList.add('active');
      renderOrganizationsTable();
    });
  }

  // Filters
  filterName.addEventListener('input', renderOrganizationsTable);
  filterRepresentative.addEventListener('input', renderOrganizationsTable);
  filterEmail.addEventListener('input', renderOrganizationsTable);
  if (filterPhone) filterPhone.addEventListener('input', renderOrganizationsTable);
  filterSort.addEventListener('change', renderOrganizationsTable);

  // New filter event listeners
  const filterActivity = document.getElementById('filterActivity');
  const filterLastSend = document.getElementById('filterLastSend');
  if (filterActivity) {
    filterActivity.addEventListener('change', renderOrganizationsTable);
  }
  if (filterLastSend) {
    filterLastSend.addEventListener('change', renderOrganizationsTable);
  }

  // Select all
  selectAllBtn.addEventListener('click', () => {
    const filteredOrgs = filterOrganizations();
    filteredOrgs.forEach(org => {
      selectedOrganizations.add(org.id);
    });
    renderOrganizationsTable();
  });

  // Deselect all
  deselectAllBtn.addEventListener('click', () => {
    const filteredOrgs = filterOrganizations();
    filteredOrgs.forEach(org => {
      selectedOrganizations.delete(org.id);
    });
    renderOrganizationsTable();
  });


  // Send button
  sendBtn.addEventListener('click', sendEmails);

  // Pause button removed - only Stop is available now

  // Stop button
  stopBtn.addEventListener('click', async () => {
    if (confirm('Gönderimi durdurmak ve tüm listeyi temizlemek istiyor musunuz?')) {
      console.log('🛑 Stopping mail send...');

      // First, stop the queue from processing
      if (queue) {
        queue.isPaused = true; // Stop queue immediately
        console.log('Queue paused to prevent further processing');
      }

      // Reset flags
      sendInProgress = false;
      completionAlertShown = false;

      // Wait a bit for any ongoing saveToFirebase() to complete
      await new Promise(resolve => setTimeout(resolve, 500));

      // Delete the job from Firebase
      if (currentJobId) {
        try {
          await deleteBulkMailJob(currentJobId);
          console.log('Job deleted from Firebase');
        } catch (error) {
          console.error('Error deleting job:', error);
        }
      }

      // Clear everything (skip job deletion since we already did it)
      await clearAllList(true);

      // Hide buttons
      sendBtn.style.display = 'inline-flex';
      sendBtn.disabled = false;
      pauseBtn.style.display = 'none';
      stopBtn.style.display = 'none';
      retryAllBtn.style.display = 'none';
      progressSection.style.display = 'none';

      console.log('✅ Mail send stopped and cleared');
    }
  });

  // Retry all button
  retryAllBtn.addEventListener('click', retryAllFailed);

  // Clear button
  clearBtn.addEventListener('click', clearAllList);

  // Listen for messages from email builder iframe
  window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'EMAIL_CONTENT_SAVED') {
      // Automatically trigger save and organization selection
      setTimeout(() => {
        const saveBtn = document.getElementById('saveEmailContentBtn');
        if (saveBtn) {
          saveBtn.click();
        }
      }, 100);
    }
  });
}

// Initialize on auth state change
onAuthStateChanged(auth, (user) => {
  // Check if we're in embedded mode
  const urlParams = new URLSearchParams(window.location.search);
  const isEmbedded = urlParams.get('embedded') === 'true';

  if (!user) {
    // In embedded mode, don't redirect - parent will handle auth
    if (!isEmbedded) {
      window.location.href = '/';
    }
    return;
  }

  // Set current user ID
  currentUserId = user.uid;
  // Set Gmail org ID to the current user's UID (per-user Gmail OAuth)
  GMAIL_ORG_ID = user.uid;

  // Initialize the app
  init();

  // Initialize Gmail Sidebar
  import('../js/gmail-auth.js').then(({ initSidebarGmail }) => {
    initSidebarGmail();
    // Update local UI based on connection
    setTimeout(updateGmailConnectionUI, 500);
  });
});

