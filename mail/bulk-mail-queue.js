import {
  getBulkMailJob,
  updateBulkMailJob,
  logBulkMailSend
} from './bulk-mail-firebase.js';

/**
 * BulkMailQueue Class
 * Manages the queue of emails to be sent with rate limiting and pause/resume functionality
 */
export class BulkMailQueue {
  constructor(jobId) {
    this.jobId = jobId;
    this.jobData = null;
    this.sendQueue = [];
    this.currentIndex = 0;
    this.isPaused = false;
    this.isProcessing = false;
    this.listeners = [];
    this.rateLimit = 2500; // 2.5 seconds in milliseconds
    this.maxRetries = 3;
    this.sendEmailFn = null;
  }

  /**
   * Load job data from Firebase
   * @param {string} jobId - Job ID
   */
  async loadFromFirebase(jobId = null) {
    try {
      const id = jobId || this.jobId;
      this.jobData = await getBulkMailJob(id);
      this.jobId = id;
      this.sendQueue = this.jobData.sendQueue || [];
      this.rateLimit = this.jobData.rateLimit || 2500;
      this.maxRetries = this.jobData.maxRetries || 3;

      // Find current index (first pending or sending item)
      this.currentIndex = this.sendQueue.findIndex(
        item => item.status === 'pending' || item.status === 'sending'
      );

      if (this.currentIndex === -1) {
        this.currentIndex = this.sendQueue.length;
      }

      console.log('Job loaded from Firebase:', {
        jobId: this.jobId,
        totalOrganizations: this.jobData.totalOrganizations,
        sentCount: this.jobData.sentCount,
        currentIndex: this.currentIndex
      });

      return this.jobData;
    } catch (error) {
      console.error('Error loading job from Firebase:', error);
      throw error;
    }
  }

  /**
   * Save current state to Firebase
   */
  async saveToFirebase() {
    try {
      // Calculate counts
      const sentCount = this.sendQueue.filter(item => item.status === 'sent').length;
      const failedCount = this.sendQueue.filter(item => item.status === 'failed').length;
      const pendingCount = this.sendQueue.filter(item => item.status === 'pending').length;

      const updates = {
        sendQueue: this.sendQueue,
        sentCount: sentCount,
        failedCount: failedCount,
        pendingCount: pendingCount,
        status: this.jobData.status
      };

      // Add timestamps based on status
      if (this.jobData.status === 'sending' && !this.jobData.startedAt) {
        updates.startedAt = new Date();
      }

      if (this.jobData.status === 'completed') {
        updates.completedAt = new Date();
      }

      await updateBulkMailJob(this.jobId, updates);
      console.log('Job saved to Firebase:', this.jobId);
    } catch (error) {
      console.error('Error saving job to Firebase:', error);
      throw error;
    }
  }

  /**
   * Process the queue
   * @param {Function} sendEmailFn - Function to send email
   */
  async processQueue(sendEmailFn) {
    if (this.isProcessing) {
      console.warn('Queue is already processing');
      return;
    }

    // Guard clause: Check if jobData is loaded
    if (!this.jobData) {
      throw new Error('Job data not loaded. Call loadFromFirebase() first.');
    }

    this.sendEmailFn = sendEmailFn;
    this.isProcessing = true;
    this.isPaused = false;
    this.jobData.status = 'sending';
    await this.saveToFirebase();

    console.log('Starting queue processing from index:', this.currentIndex);

    try {
      for (let i = this.currentIndex; i < this.sendQueue.length; i++) {
        // Check if paused
        if (this.isPaused) {
          console.log('Queue paused at index:', i);
          this.currentIndex = i;
          break;
        }

        const item = this.sendQueue[i];

        // Skip if already sent
        if (item.status === 'sent') {
          continue;
        }

        // Update status to sending
        item.status = 'sending';
        await this.saveToFirebase();
        this.notifyListeners();

        try {
          // Send email
          console.log(`Sending email to ${item.organizationEmail} (${i + 1}/${this.sendQueue.length})`);
          const result = await this.sendEmailWithRetry(item, this.maxRetries);

          // Success
          item.status = 'sent';
          item.sentAt = new Date();
          item.gmailMessageId = result.id || null;

          // Log to Firebase
          await logBulkMailSend({
            jobId: this.jobId,
            organizationId: item.organizationId,
            organizationEmail: item.organizationEmail,
            subject: this.jobData.subject,
            gmailMessageId: result.id || null,
            status: 'sent',
            error: null,
            retryAttempt: item.retryCount || 0
          });

          console.log(`Email sent successfully to ${item.organizationEmail}`);

        } catch (error) {
          // Failure
          item.status = 'failed';
          item.error = error.message;

          // Log to Firebase
          await logBulkMailSend({
            jobId: this.jobId,
            organizationId: item.organizationId,
            organizationEmail: item.organizationEmail,
            subject: this.jobData.subject,
            gmailMessageId: null,
            status: 'failed',
            error: error.message,
            retryAttempt: item.retryCount || 0
          });

          console.error(`Failed to send email to ${item.organizationEmail}:`, error.message);
        }

        // Save to Firebase and notify listeners
        await this.saveToFirebase();
        this.notifyListeners();

        // Rate limiting - wait before next send
        if (i < this.sendQueue.length - 1 && !this.isPaused) {
          console.log(`Waiting ${this.rateLimit}ms before next send...`);
          await this.delay(this.rateLimit);
        }

        this.currentIndex = i + 1;
      }

      // Check if completed
      if (this.currentIndex >= this.sendQueue.length && !this.isPaused) {
        this.jobData.status = 'completed';
        await this.saveToFirebase();
        this.notifyListeners();
        console.log('Queue processing completed');
      }

    } catch (error) {
      console.error('Error processing queue:', error);
      this.jobData.status = 'failed';
      await this.saveToFirebase();
      throw error;
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Send email with retry logic
   * @param {Object} item - Queue item
   * @param {number} maxRetries - Maximum retry attempts
   * @returns {Promise<Object>} - Send result
   */
  async sendEmailWithRetry(item, maxRetries = 3) {
    let lastError = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        item.retryCount = attempt - 1;
        const result = await this.sendEmailFn(item, this.jobData);
        return result;

      } catch (error) {
        lastError = error;
        console.error(`Send attempt ${attempt}/${maxRetries} failed:`, error.message);

        // Rate limit error - wait 60 seconds
        if (error.message.includes('429') || error.message.includes('quota')) {
          console.log('Rate limit hit, waiting 60 seconds...');
          await this.delay(60000);
          continue;
        }

        // Last attempt
        if (attempt === maxRetries) {
          throw error;
        }

        // Exponential backoff
        const backoffDelay = Math.pow(2, attempt) * 1000;
        console.log(`Retrying in ${backoffDelay}ms...`);
        await this.delay(backoffDelay);
      }
    }

    throw lastError;
  }

  /**
   * Process a single item (for retry)
   * @param {Object} item - Queue item
   */
  async processSingleItem(item) {
    try {
      item.status = 'sending';
      await this.saveToFirebase();
      this.notifyListeners();

      const result = await this.sendEmailWithRetry(item, this.maxRetries);

      // Success
      item.status = 'sent';
      item.sentAt = new Date();
      item.gmailMessageId = result.id || null;

      await logBulkMailSend({
        jobId: this.jobId,
        organizationId: item.organizationId,
        organizationEmail: item.organizationEmail,
        subject: this.jobData.subject,
        gmailMessageId: result.id || null,
        status: 'sent',
        error: null,
        retryAttempt: item.retryCount || 0
      });

      console.log(`Email sent successfully to ${item.organizationEmail} (retry)`);

    } catch (error) {
      // Failure
      item.status = 'failed';
      item.error = error.message;

      await logBulkMailSend({
        jobId: this.jobId,
        organizationId: item.organizationId,
        organizationEmail: item.organizationEmail,
        subject: this.jobData.subject,
        gmailMessageId: null,
        status: 'failed',
        error: error.message,
        retryAttempt: item.retryCount || 0
      });

      console.error(`Failed to retry send to ${item.organizationEmail}:`, error.message);
    }

    await this.saveToFirebase();
    this.notifyListeners();
  }

  /**
   * Pause the queue
   */
  async pause() {
    this.isPaused = true;
    this.jobData.status = 'paused';
    await this.saveToFirebase();
    this.notifyListeners();
    console.log('Queue paused');
  }

  /**
   * Resume the queue
   */
  async resume() {
    this.isPaused = false;
    this.jobData.status = 'sending';
    await this.saveToFirebase();
    this.notifyListeners();
    console.log('Queue resumed');

    // Continue processing if not already processing
    if (!this.isProcessing && this.sendEmailFn) {
      await this.processQueue(this.sendEmailFn);
    }
  }

  /**
   * Add a listener for state changes
   * @param {Function} callback - Callback function
   */
  addListener(callback) {
    this.listeners.push(callback);
  }

  /**
   * Remove a listener
   * @param {Function} callback - Callback function
   */
  removeListener(callback) {
    this.listeners = this.listeners.filter(cb => cb !== callback);
  }

  /**
   * Notify all listeners
   */
  notifyListeners() {
    const state = this.getState();
    this.listeners.forEach(callback => {
      try {
        callback(state);
      } catch (error) {
        console.error('Error in listener callback:', error);
      }
    });
  }

  /**
   * Get current state
   * @returns {Object} - Current state
   */
  getState() {
    return {
      jobId: this.jobId,
      status: this.jobData?.status,
      totalOrganizations: this.sendQueue.length,
      sentCount: this.sendQueue.filter(item => item.status === 'sent').length,
      failedCount: this.sendQueue.filter(item => item.status === 'failed').length,
      pendingCount: this.sendQueue.filter(item => item.status === 'pending').length,
      currentIndex: this.currentIndex,
      isPaused: this.isPaused,
      isProcessing: this.isProcessing,
      sendQueue: this.sendQueue
    };
  }

  /**
   * Delay helper
   * @param {number} ms - Milliseconds to delay
   * @returns {Promise<void>}
   */
  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Reset all failed items to pending
   */
  async retryAllFailed() {
    const failedItems = this.sendQueue.filter(item => item.status === 'failed');

    failedItems.forEach(item => {
      if (item.retryCount < this.maxRetries) {
        item.status = 'pending';
        item.error = null;
      }
    });

    // Reset current index to first pending
    this.currentIndex = this.sendQueue.findIndex(item => item.status === 'pending');
    if (this.currentIndex === -1) {
      this.currentIndex = this.sendQueue.length;
    }

    await this.saveToFirebase();
    this.notifyListeners();

    console.log(`${failedItems.length} failed items reset to pending`);
  }
}
