import { db } from '../js/firebase-config.js';
import {
  collection,
  doc,
  setDoc,
  getDoc,
  deleteDoc,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

/**
 * Save selected organizations for bulk mail to Firebase
 * @param {string} userId - User ID
 * @param {Array} organizations - Array of selected organization objects
 * @param {string} emailSubject - Email subject
 * @param {HTMLElement} emailContentElement - Cloned email content element
 * @returns {Promise<void>}
 */
export async function saveSelectedOrganizations(userId, organizations, emailSubject = '', emailContentElement = null) {
  try {
    const data = {
      organizations: organizations.map(org => ({
        id: org.id,
        name: org.name,
        companyName: org.companyName || org.name,
        email: org.email,
        eventCount: org.eventCount || 0,
        commission: org.commission || 0,
        status: org.status || 'pending'
      })),
      emailSubject: emailSubject,
      // Store email content as HTML string
      emailContent: emailContentElement ? emailContentElement.outerHTML : '',
      updatedAt: serverTimestamp(),
      count: organizations.length
    };

    const docRef = doc(db, 'bulkMailTempSelections', userId);
    await setDoc(docRef, data);
    console.log('Selected organizations saved to Firebase');
  } catch (error) {
    console.error('Error saving selected organizations:', error);
    throw error;
  }
}

/**
 * Load selected organizations from Firebase
 * @param {string} userId - User ID
 * @returns {Promise<Object|null>} - Object containing organizations array, emailSubject, and emailContent, or null if not found
 */
export async function loadSelectedOrganizations(userId) {
  try {
    const docRef = doc(db, 'bulkMailTempSelections', userId);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const data = docSnap.data();

      // Parse emailContent back to HTMLElement if it exists
      let emailContentElement = null;
      if (data.emailContent) {
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = data.emailContent;
        emailContentElement = tempDiv.firstElementChild;
      }

      return {
        organizations: data.organizations || [],
        emailSubject: data.emailSubject || '',
        emailContentElement: emailContentElement,
        emailContentHTML: data.emailContent || '',
        count: data.count || 0
      };
    } else {
      return null;
    }
  } catch (error) {
    console.error('Error loading selected organizations:', error);
    throw error;
  }
}

/**
 * Clear selected organizations from Firebase
 * @param {string} userId - User ID
 * @returns {Promise<void>}
 */
export async function clearSelectedOrganizations(userId) {
  try {
    const docRef = doc(db, 'bulkMailTempSelections', userId);
    await deleteDoc(docRef);
    console.log('Selected organizations cleared from Firebase');
  } catch (error) {
    console.error('Error clearing selected organizations:', error);
    throw error;
  }
}

/**
 * Update specific organizations' status
 * @param {string} userId - User ID
 * @param {Array<string>} orgIds - Array of organization IDs to update
 * @param {string} status - New status (e.g., 'sent', 'failed', 'pending')
 * @returns {Promise<void>}
 */
export async function updateOrganizationStatus(userId, orgIds, status) {
  try {
    const docRef = doc(db, 'bulkMailTempSelections', userId);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const data = docSnap.data();
      const organizations = data.organizations || [];

      // Update status for matching organizations
      const updatedOrgs = organizations.map(org => {
        if (orgIds.includes(org.id)) {
          return { ...org, status };
        }
        return org;
      });

      await setDoc(docRef, {
        ...data,
        organizations: updatedOrgs,
        updatedAt: serverTimestamp()
      });

      console.log(`Updated ${orgIds.length} organizations to status: ${status}`);
    }
  } catch (error) {
    console.error('Error updating organization status:', error);
    throw error;
  }
}

/**
 * Remove specific organizations from the selection
 * @param {string} userId - User ID
 * @param {Array<string>} orgIds - Array of organization IDs to remove
 * @returns {Promise<number>} - Number of remaining organizations
 */
export async function removeOrganizations(userId, orgIds) {
  try {
    const docRef = doc(db, 'bulkMailTempSelections', userId);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const data = docSnap.data();
      const organizations = data.organizations || [];

      // Filter out organizations to be removed
      const updatedOrgs = organizations.filter(org => !orgIds.includes(org.id));

      if (updatedOrgs.length === 0) {
        // If no organizations left, delete the document
        await deleteDoc(docRef);
        return 0;
      } else {
        await setDoc(docRef, {
          ...data,
          organizations: updatedOrgs,
          count: updatedOrgs.length,
          updatedAt: serverTimestamp()
        });

        console.log(`Removed ${orgIds.length} organizations, ${updatedOrgs.length} remaining`);
        return updatedOrgs.length;
      }
    }

    return 0;
  } catch (error) {
    console.error('Error removing organizations:', error);
    throw error;
  }
}
