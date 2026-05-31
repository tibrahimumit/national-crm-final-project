import { db } from '../js/firebase-config.js';
import {
  collection,
  doc,
  addDoc,
  getDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  onSnapshot
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

/**
 * Create a new bulk mail job
 * @param {Object} jobData - Job data including subject, messageBody, selectedOrganizations
 * @returns {Promise<string>} - Job ID
 */
export async function createBulkMailJob(jobData) {
  try {
    const job = {
      subject: jobData.subject,
      messageBody: jobData.messageBody,
      selectedOrganizationIds: jobData.selectedOrganizationIds,
      totalOrganizations: jobData.totalOrganizations,
      status: 'draft',
      sentCount: 0,
      failedCount: 0,
      pendingCount: jobData.totalOrganizations,
      sendQueue: jobData.sendQueue,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      startedAt: null,
      completedAt: null,
      rateLimit: 2500, // 2.5 seconds
      maxRetries: 3
    };

    const docRef = await addDoc(collection(db, 'bulkMailJobs'), job);
    console.log('Bulk mail job created with ID:', docRef.id);
    return docRef.id;
  } catch (error) {
    console.error('Error creating bulk mail job:', error);
    throw error;
  }
}

/**
 * Get a bulk mail job by ID
 * @param {string} jobId - Job ID
 * @returns {Promise<Object>} - Job data
 */
export async function getBulkMailJob(jobId) {
  try {
    const docRef = doc(db, 'bulkMailJobs', jobId);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      return {
        id: docSnap.id,
        ...docSnap.data()
      };
    } else {
      throw new Error('Job not found');
    }
  } catch (error) {
    console.error('Error getting bulk mail job:', error);
    throw error;
  }
}

/**
 * Update a bulk mail job
 * @param {string} jobId - Job ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<void>}
 */
export async function updateBulkMailJob(jobId, updates) {
  try {
    const docRef = doc(db, 'bulkMailJobs', jobId);
    await updateDoc(docRef, {
      ...updates,
      updatedAt: serverTimestamp()
    });
    console.log('Bulk mail job updated:', jobId);
  } catch (error) {
    console.error('Error updating bulk mail job:', error);
    throw error;
  }
}

/**
 * Delete a bulk mail job
 * @param {string} jobId - Job ID
 * @returns {Promise<void>}
 */
export async function deleteBulkMailJob(jobId) {
  try {
    const docRef = doc(db, 'bulkMailJobs', jobId);
    await deleteDoc(docRef);
    console.log('Bulk mail job deleted:', jobId);
  } catch (error) {
    console.error('Error deleting bulk mail job:', error);
    throw error;
  }
}

/**
 * Get active bulk mail jobs (sending or paused)
 * @returns {Promise<Array>} - Array of active jobs
 */
export async function getActiveJobs() {
  try {
    const q = query(
      collection(db, 'bulkMailJobs'),
      where('status', 'in', ['sending', 'paused'])
    );

    const snapshot = await getDocs(q);
    const jobs = [];

    snapshot.forEach((doc) => {
      jobs.push({
        id: doc.id,
        ...doc.data()
      });
    });

    // Sort by updatedAt client-side (newest first)
    jobs.sort((a, b) => {
      const aTime = a.updatedAt?.toMillis?.() || 0;
      const bTime = b.updatedAt?.toMillis?.() || 0;
      return bTime - aTime;
    });

    // Return only the most recent job
    return jobs.length > 0 ? [jobs[0]] : [];
  } catch (error) {
    console.error('Error getting active jobs:', error);
    throw error;
  }
}

/**
 * Listen to a bulk mail job in real-time
 * @param {string} jobId - Job ID
 * @param {Function} callback - Callback function to handle updates
 * @returns {Function} - Unsubscribe function
 */
export function listenToBulkMailJob(jobId, callback) {
  try {
    const docRef = doc(db, 'bulkMailJobs', jobId);
    const unsubscribe = onSnapshot(docRef, (docSnap) => {
      if (docSnap.exists()) {
        callback({
          id: docSnap.id,
          ...docSnap.data()
        });
      }
    }, (error) => {
      console.error('Error listening to bulk mail job:', error);
    });

    return unsubscribe;
  } catch (error) {
    console.error('Error setting up listener:', error);
    throw error;
  }
}

/**
 * Log a bulk mail send
 * @param {Object} logData - Log data including jobId, organizationId, status, etc.
 * @returns {Promise<string>} - Log ID
 */
export async function logBulkMailSend(logData) {
  try {
    const log = {
      jobId: logData.jobId,
      organizationId: logData.organizationId,
      organizationEmail: logData.organizationEmail,
      subject: logData.subject,
      gmailMessageId: logData.gmailMessageId || null,
      status: logData.status, // 'sent' or 'failed'
      error: logData.error || null,
      sentAt: serverTimestamp(),
      retryAttempt: logData.retryAttempt || 0
    };

    const docRef = await addDoc(collection(db, 'bulkMailLogs'), log);
    console.log('Bulk mail send logged with ID:', docRef.id);
    return docRef.id;
  } catch (error) {
    console.error('Error logging bulk mail send:', error);
    throw error;
  }
}

/**
 * Get last send dates for multiple organizations
 * @param {Array<string>} organizationIds - Array of organization IDs
 * @returns {Promise<Map<string, Date>>} - Map of organization ID to last send date
 */
export async function getLastSendDates(organizationIds) {
  try {
    console.log('[getLastSendDates] Called with', organizationIds?.length, 'organization IDs');

    if (!organizationIds || organizationIds.length === 0) {
      return new Map();
    }

    const lastSendMap = new Map();

    // Firebase 'in' query max 10 items - chunk into groups of 10
    const chunks = [];
    for (let i = 0; i < organizationIds.length; i += 10) {
      chunks.push(organizationIds.slice(i, i + 10));
    }

    for (const chunk of chunks) {
      const q = query(
        collection(db, 'bulkMailLogs'),
        where('organizationId', 'in', chunk),
        where('status', '==', 'sent')
      );

      const snapshot = await getDocs(q);
      console.log('[getLastSendDates] Found', snapshot.size, 'sent emails for chunk');

      // Find latest send for each organization
      snapshot.forEach(doc => {
        const data = doc.data();
        const orgId = data.organizationId;
        const sentAt = data.sentAt?.toDate ? data.sentAt.toDate() : new Date(data.sentAt);

        const existing = lastSendMap.get(orgId);
        if (!existing || sentAt > existing) {
          lastSendMap.set(orgId, sentAt);
        }
      });
    }

    console.log('[getLastSendDates] Returning map with', lastSendMap.size, 'entries');
    return lastSendMap;
  } catch (error) {
    console.error('Error getting last send dates:', error);
    // Return empty map on error to allow operations to continue
    return new Map();
  }
}

/**
 * Check for duplicate sends in the last 24 hours
 * @param {Array<string>} organizationIds - Organization IDs to check
 * @param {string} subject - Email subject
 * @returns {Promise<number>} - Number of duplicates found
 */
export async function checkDuplicates(organizationIds, subject) {
  try {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);

    let duplicateCount = 0;

    // Firebase 'in' query max 10 items - chunk into groups of 10
    const chunks = [];
    for (let i = 0; i < organizationIds.length; i += 10) {
      chunks.push(organizationIds.slice(i, i + 10));
    }

    for (const chunk of chunks) {
      // Simple query - only organizationId to avoid composite index
      const q = query(
        collection(db, 'bulkMailLogs'),
        where('organizationId', 'in', chunk)
      );

      const snapshot = await getDocs(q);

      // Filter by subject, status, and date on client side
      snapshot.forEach(doc => {
        const data = doc.data();
        const sentAt = data.sentAt?.toDate ? data.sentAt.toDate() : new Date(data.sentAt);

        if (data.subject === subject &&
          data.status === 'sent' &&
          sentAt > yesterday) {
          duplicateCount++;
        }
      });
    }

    return duplicateCount;
  } catch (error) {
    console.error('Error checking duplicates:', error);
    // Don't throw - just return 0 to allow mail sending
    return 0;
  }
}

/**
 * Get bulk mail logs for a specific job
 * @param {string} jobId - Job ID
 * @returns {Promise<Array>} - Array of logs
 */
export async function getBulkMailLogs(jobId) {
  try {
    const q = query(
      collection(db, 'bulkMailLogs'),
      where('jobId', '==', jobId),
      orderBy('sentAt', 'desc')
    );

    const snapshot = await getDocs(q);
    const logs = [];

    snapshot.forEach((doc) => {
      logs.push({
        id: doc.id,
        ...doc.data()
      });
    });

    return logs;
  } catch (error) {
    console.error('Error getting bulk mail logs:', error);
    throw error;
  }
}

/**
 * Get bulk mail statistics for a specific job
 * @param {string} jobId - Job ID
 * @returns {Promise<Object>} - Statistics object
 */
export async function getBulkMailStats(jobId) {
  try {
    const logs = await getBulkMailLogs(jobId);

    const stats = {
      total: logs.length,
      sent: logs.filter(log => log.status === 'sent').length,
      failed: logs.filter(log => log.status === 'failed').length,
      logs: logs
    };

    return stats;
  } catch (error) {
    console.error('Error getting bulk mail stats:', error);
    throw error;
  }
}
