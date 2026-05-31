/**
 * Gmail API Authentication & Authorization Module
 * Handles OAuth2 flow for Gmail API integration
 * Per-user Gmail OAuth: each CRM user connects their own Gmail account.
 */
import { auth } from './firebase-config.js';
import { GMAIL_CLIENT_SECRET } from './local-secrets.js';

// Google OAuth2 Configuration
const GMAIL_CONFIG = {
  clientId: '781796056309-rprc6n21g08tjj8brhtghv48ttna9csa.apps.googleusercontent.com',
  redirectUri: 'http://127.0.0.1:5502/gmail-callback.html',
  scope: 'https://mail.google.com/',
  discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/gmail/v1/rest'],
  authEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token'
};

/**
 * Get the current logged-in user's unique Gmail connection key.
 * Uses Firebase Auth UID so each user has their own Gmail token.
 * @returns {string|null} User UID or null if not logged in
 */
export function getCurrentUserGmailId() {
  const user = auth.currentUser;
  if (!user) {
    console.warn('getCurrentUserGmailId: No user logged in');
    return null;
  }
  return user.uid;
}

/**
 * Initialize Gmail API client
 */
export function initGmailClient() {
  return new Promise((resolve, reject) => {
    try {
      gapi.load('client:auth2', async () => {
        try {
          await gapi.client.init({
            clientId: GMAIL_CONFIG.clientId,
            discoveryDocs: GMAIL_CONFIG.discoveryDocs,
            scope: GMAIL_CONFIG.scope
          });

          console.log('Gmail API client initialized');
          resolve(gapi.client);
        } catch (error) {
          console.error('Error initializing Gmail API client:', error);
          reject(error);
        }
      });
    } catch (error) {
      console.error('Error loading GAPI:', error);
      reject(error);
    }
  });
}

/**
 * Check if user has an active Gmail connection for this organization
 * @param {string} organizationId - Organization ID
 * @returns {Object|null} Connection info or null
 */
export function getGmailConnection(organizationId) {
  try {
    const key = `gmail_token_${organizationId}`;
    const storedData = localStorage.getItem(key);

    if (!storedData) {
      return null;
    }

    const connectionData = JSON.parse(storedData);

    // Check if token is expired
    if (connectionData.expiresAt && Date.now() >= connectionData.expiresAt) {
      console.log('Gmail token expired');
      removeGmailConnection(organizationId);
      return null;
    }

    return connectionData;
  } catch (error) {
    console.error('Error getting Gmail connection:', error);
    return null;
  }
}

/**
 * Save Gmail connection data
 * @param {string} organizationId - Organization ID
 * @param {Object} tokenData - Token data from OAuth2 flow
 */
export function saveGmailConnection(organizationId, tokenData) {
  try {
    const key = `gmail_token_${organizationId}`;

    const connectionData = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresIn: tokenData.expires_in,
      expiresAt: Date.now() + (tokenData.expires_in * 1000),
      scope: tokenData.scope,
      tokenType: tokenData.token_type,
      connectedAt: Date.now(),
      email: tokenData.email || null
    };

    localStorage.setItem(key, JSON.stringify(connectionData));
    console.log('Gmail connection saved for organization:', organizationId);

    return connectionData;
  } catch (error) {
    console.error('Error saving Gmail connection:', error);
    throw error;
  }
}

/**
 * Remove Gmail connection data
 * @param {string} organizationId - Organization ID
 */
export function removeGmailConnection(organizationId) {
  try {
    const key = `gmail_token_${organizationId}`;
    localStorage.removeItem(key);
    console.log('Gmail connection removed for organization:', organizationId);
  } catch (error) {
    console.error('Error removing Gmail connection:', error);
  }
}

/**
 * Start Gmail OAuth2 authorization flow
 * @param {string} organizationId - Organization ID to associate with the connection
 */
export async function startGmailAuth(organizationId) {
  try {
    console.log('Starting Gmail OAuth2 flow for organization:', organizationId);

    // Store organization ID in session storage for callback
    sessionStorage.setItem('gmail_auth_org_id', organizationId);

    // Store current URL to return after auth
    const currentUrl = window.location.href;
    sessionStorage.setItem('gmail_auth_return_url', currentUrl);

    // Generate state parameter for security
    const state = generateRandomString(32);
    sessionStorage.setItem('gmail_auth_state', state);

    // Build authorization URL
    const authParams = new URLSearchParams({
      client_id: GMAIL_CONFIG.clientId,
      redirect_uri: GMAIL_CONFIG.redirectUri,
      response_type: 'code',
      scope: GMAIL_CONFIG.scope,
      access_type: 'offline',
      prompt: 'select_account consent',
      state: state
    });

    const authUrl = `${GMAIL_CONFIG.authEndpoint}?${authParams.toString()}`;

    // Open authorization window
    window.location.href = authUrl;
  } catch (error) {
    console.error('Error starting Gmail auth:', error);
    throw error;
  }
}

/**
 * Handle OAuth2 callback and exchange code for tokens
 * @param {string} code - Authorization code from OAuth2 callback
 * @param {string} state - State parameter for security verification
 */
export async function handleGmailCallback(code, state) {
  try {
    // Verify state parameter
    const storedState = sessionStorage.getItem('gmail_auth_state');
    if (state !== storedState) {
      throw new Error('State parameter mismatch. Possible CSRF attack.');
    }

    // Get organization ID
    const organizationId = sessionStorage.getItem('gmail_auth_org_id');
    if (!organizationId) {
      throw new Error('Organization ID not found in session');
    }

    console.log('Exchanging authorization code for tokens...');

    // Exchange code for tokens
    const tokenResponse = await fetch(GMAIL_CONFIG.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        code: code,
        client_id: GMAIL_CONFIG.clientId,
        client_secret: GMAIL_CLIENT_SECRET,
        redirect_uri: GMAIL_CONFIG.redirectUri,
        grant_type: 'authorization_code'
      })
    });

    if (!tokenResponse.ok) {
      const errorData = await tokenResponse.json();
      throw new Error(`Token exchange failed: ${errorData.error_description || errorData.error}`);
    }

    const tokenData = await tokenResponse.json();
    console.log('Tokens received successfully');

    // Get user's Gmail email address
    const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`
      }
    });

    if (userInfoResponse.ok) {
      const userInfo = await userInfoResponse.json();
      tokenData.email = userInfo.email;
    }

    // Save connection
    const connectionData = saveGmailConnection(organizationId, tokenData);

    // Clean up session storage
    sessionStorage.removeItem('gmail_auth_state');
    sessionStorage.removeItem('gmail_auth_org_id');

    return {
      organizationId,
      connectionData
    };
  } catch (error) {
    console.error('Error handling Gmail callback:', error);

    // Clean up session storage
    sessionStorage.removeItem('gmail_auth_state');
    sessionStorage.removeItem('gmail_auth_org_id');

    throw error;
  }
}

/**
 * Refresh access token using refresh token
 * @param {string} organizationId - Organization ID
 */
export async function refreshGmailToken(organizationId) {
  try {
    const connection = getGmailConnection(organizationId);

    if (!connection || !connection.refreshToken) {
      throw new Error('No refresh token available');
    }

    console.log('Refreshing Gmail access token...');

    const tokenResponse = await fetch(GMAIL_CONFIG.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        refresh_token: connection.refreshToken,
        client_id: GMAIL_CONFIG.clientId,
        client_secret: GMAIL_CLIENT_SECRET,
        grant_type: 'refresh_token'
      })
    });

    if (!tokenResponse.ok) {
      const errorData = await tokenResponse.json();
      throw new Error(`Token refresh failed: ${errorData.error_description || errorData.error}`);
    }

    const tokenData = await tokenResponse.json();

    // Update connection with new token
    const updatedConnection = {
      ...connection,
      accessToken: tokenData.access_token,
      expiresIn: tokenData.expires_in,
      expiresAt: Date.now() + (tokenData.expires_in * 1000)
    };

    const key = `gmail_token_${organizationId}`;
    localStorage.setItem(key, JSON.stringify(updatedConnection));

    console.log('Access token refreshed successfully');
    return updatedConnection;
  } catch (error) {
    console.error('Error refreshing token:', error);
    // If refresh fails, remove the connection
    removeGmailConnection(organizationId);
    throw error;
  }
}

/**
 * Disconnect Gmail account
 * @param {string} organizationId - Organization ID
 */
export async function disconnectGmail(organizationId) {
  try {
    const connection = getGmailConnection(organizationId);

    if (!connection) {
      console.log('No Gmail connection to disconnect');
      return;
    }

    // Revoke token
    try {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${connection.accessToken}`, {
        method: 'POST'
      });
      console.log('Gmail token revoked');
    } catch (error) {
      console.warn('Error revoking token:', error);
      // Continue even if revocation fails
    }

    // Remove local connection data
    removeGmailConnection(organizationId);

    return true;
  } catch (error) {
    console.error('Error disconnecting Gmail:', error);
    throw error;
  }
}

/**
 * Get Gmail API client with valid access token
 * @param {string} organizationId - Organization ID
 */
export async function getGmailApiClient(organizationId) {
  try {
    let connection = getGmailConnection(organizationId);

    if (!connection) {
      throw new Error('No Gmail connection found. Please connect Gmail first.');
    }

    // Check if token needs refresh (refresh 5 minutes before expiry)
    const shouldRefresh = connection.expiresAt && (Date.now() + 5 * 60 * 1000) >= connection.expiresAt;

    if (shouldRefresh && connection.refreshToken) {
      connection = await refreshGmailToken(organizationId);
    }

    return {
      accessToken: connection.accessToken,
      email: connection.email
    };
  } catch (error) {
    console.error('Error getting Gmail API client:', error);
    throw error;
  }
}

/**
 * Generate random string for state parameter
 * @param {number} length - Length of random string
 */
function generateRandomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * Check if Gmail API is available
 */
export function isGmailApiAvailable() {
  return typeof gapi !== 'undefined';
}

/**
 * Initialize Sidebar Gmail Integration
 */
export function initSidebarGmail() {
  const sidebarUserSection = document.querySelector('.sidebar-user-section');
  if (!sidebarUserSection) return;

  // Create or get Gmail status container
  let gmailStatusContainer = document.getElementById('sidebarGmailStatus');
  if (!gmailStatusContainer) {
    gmailStatusContainer = document.createElement('div');
    gmailStatusContainer.id = 'sidebarGmailStatus';
    gmailStatusContainer.className = 'sidebar-gmail-status';
    // Insert before user info
    sidebarUserSection.insertBefore(gmailStatusContainer, sidebarUserSection.firstChild);
  }

  updateSidebarGmailStatus();
}

/**
 * Update Sidebar Gmail Status UI
 */
export function updateSidebarGmailStatus() {
  const container = document.getElementById('sidebarGmailStatus');
  if (!container) return;

  const userId = getCurrentUserGmailId();
  const connection = userId ? getGmailConnection(userId) : null;

  if (connection) {
    // Connected State
    container.innerHTML = `
      <div class="gmail-status-connected" style="margin-bottom: 15px; padding: 10px; background: #E8F5E9; border-radius: 8px; border: 1px solid #81C784; display: flex; align-items: center; gap: 10px;">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2E7D32" stroke-width="2">
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
          <polyline points="22 4 12 14.01 9 11.01"></polyline>
        </svg>
        <div style="flex: 1;">
          <div style="font-size: 11px; color: #2E7D32; font-weight: 600;">Gmail Bağlı</div>
          <div style="font-size: 10px; color: #4CAF50; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 110px;" title="${connection.email || ''}">${connection.email || 'Hesap Bağlı'}</div>
        </div>
        <button id="sidebarGmailDisconnect" style="background: none; border: none; cursor: pointer; padding: 4px; color: #C62828;">
           <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
    `;

    // Add disconnect listener
    const disconnectBtn = document.getElementById('sidebarGmailDisconnect');
    if (disconnectBtn) {
      disconnectBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm('Gmail bağlantısını kesmek istediğinize emin misiniz?')) {
          const uid = getCurrentUserGmailId();
          if (uid) disconnectGmail(uid);
          updateSidebarGmailStatus();
          window.location.reload();
        }
      });
    }

  } else {
    // Disconnected State
    container.innerHTML = `
      <div class="gmail-status-disconnected" style="margin-bottom: 15px;">
        <button id="sidebarGmailConnect" style="width: 100%; padding: 8px; background: #fff; border: 1px solid #E0E0E0; border-radius: 8px; display: flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer; transition: all 0.2s; color: #5f6368; font-size: 13px; font-weight: 500;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path d="M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z" fill="#EA4335"/>
          </svg>
          Gmail Oturum Aç
        </button>
      </div>
    `;

    // Add connect listener
    const connectBtn = document.getElementById('sidebarGmailConnect');
    if (connectBtn) {
      connectBtn.addEventListener('click', async () => {
        try {
          const uid = getCurrentUserGmailId();
          if (!uid) {
            alert('Gmail bağlamak için önce CRM\'e giriş yapmalısınız.');
            return;
          }
          connectBtn.textContent = 'Bağlanıyor...';
          await startGmailAuth(uid);
        } catch (error) {
          console.error('Sidebar connection error:', error);
          connectBtn.innerHTML = `
             <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path d="M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z" fill="#EA4335"/>
          </svg> Gmail Oturum Aç
            `;
          alert('Bağlantı başlatılamadı: ' + error.message);
        }
      });
    }
  }
}