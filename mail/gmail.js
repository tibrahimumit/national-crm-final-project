/**
 * Gmail API - Message Fetching & Management
 * Handles fetching and displaying Gmail messages
 */

import { getGmailApiClient, getGmailConnection } from '../js/gmail-auth.js';
import { auth, db } from '../js/firebase-config.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

/**
 * Fetch messages from Gmail
 * @param {string} organizationId - Organization ID
 * @param {Object} options - Fetch options
 * @returns {Array} Array of message objects
 */
export async function fetchGmailMessages(organizationId, options = {}) {
  try {
    const client = await getGmailApiClient(organizationId);

    const {
      maxResults = 50,
      query = '',
      labelIds = ['INBOX']
    } = options;

    console.log('Fetching Gmail messages...');

    // Build query parameters
    const params = new URLSearchParams({
      maxResults: maxResults.toString(),
      labelIds: labelIds.join(',')
    });

    if (query) {
      params.append('q', query);
    }

    // Fetch message list
    const listResponse = await fetch(`${GMAIL_API_BASE}/messages?${params}`, {
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!listResponse.ok) {
      const errorData = await listResponse.json();
      throw new Error(`Failed to fetch messages: ${errorData.error?.message || listResponse.statusText}`);
    }

    const listData = await listResponse.json();
    const messageIds = listData.messages || [];

    if (messageIds.length === 0) {
      console.log('No messages found');
      return [];
    }

    console.log(`Found ${messageIds.length} messages, fetching details...`);

    // Fetch details for each message (in batches to prevent 429 Too Many Requests)
    const messages = [];
    const batchSize = 10;
    for (let i = 0; i < messageIds.length; i += batchSize) {
      const batch = messageIds.slice(i, i + batchSize);
      const batchPromises = batch.map(msg => fetchMessageDetails(client.accessToken, msg.id));
      const batchResults = await Promise.all(batchPromises);
      messages.push(...batchResults);
      // Optional small delay between batches
      if (i + batchSize < messageIds.length) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }

    // Filter out any failed fetches
    const validMessages = messages.filter(msg => msg !== null);

    console.log(`Successfully fetched ${validMessages.length} messages`);
    return validMessages;

  } catch (error) {
    console.error('Error fetching Gmail messages:', error);
    throw error;
  }
}

/**
 * Fetch details for a specific message
 * @param {string} accessToken - Gmail API access token
 * @param {string} messageId - Message ID
 * @returns {Object|null} Message object or null if failed
 */
async function fetchMessageDetails(accessToken, messageId) {
  try {
    const response = await fetch(`${GMAIL_API_BASE}/messages/${messageId}?format=full`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      console.warn(`Failed to fetch message ${messageId}`);
      return null;
    }

    const data = await response.json();
    return parseMessage(data);

  } catch (error) {
    console.warn(`Error fetching message ${messageId}:`, error);
    return null;
  }
}

/**
 * Parse Gmail API message data into a readable format
 * @param {Object} rawMessage - Raw message data from Gmail API
 * @returns {Object} Parsed message object
 */
function parseMessage(rawMessage) {
  try {
    const headers = rawMessage.payload.headers;

    // Extract headers
    const getHeader = (name) => {
      const header = headers.find(h => h.name.toLowerCase() === name.toLowerCase());
      return header ? header.value : '';
    };

    const subject = decodeMimeEncodedWord(getHeader('Subject')) || '(No Subject)';
    const from = getHeader('From');
    const to = getHeader('To');
    const date = getHeader('Date');
    const messageId = getHeader('Message-ID');

    // Parse date
    const parsedDate = date ? new Date(date) : new Date(parseInt(rawMessage.internalDate));

    // Extract body
    const body = extractMessageBody(rawMessage.payload);

    // Extract snippet
    const snippet = rawMessage.snippet || '';

    return {
      id: rawMessage.id,
      threadId: rawMessage.threadId,
      subject: subject,
      from: parseEmailAddress(from),
      to: parseEmailAddress(to),
      date: parsedDate,
      dateString: parsedDate.toLocaleString('tr-TR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }),
      messageId: messageId,
      snippet: cleanEmailBody(snippet), // Clean snippet too
      body: cleanEmailBody(body), // Clean the body to remove email formatting
      labelIds: rawMessage.labelIds || [],
      internalDate: rawMessage.internalDate
    };

  } catch (error) {
    console.error('Error parsing message:', error);
    return null;
  }
}

/**
 * Extract message body from payload
 * @param {Object} payload - Message payload
 * @returns {string} Message body
 */
function extractMessageBody(payload) {
  try {
    let body = '';

    // Check if payload has body data directly
    if (payload.body && payload.body.data) {
      body = decodeBase64(payload.body.data);
    }
    // Check if payload has parts
    else if (payload.parts && payload.parts.length > 0) {
      // Try to find text/plain or text/html part
      const textPart = payload.parts.find(part => part.mimeType === 'text/plain');
      const htmlPart = payload.parts.find(part => part.mimeType === 'text/html');

      if (textPart && textPart.body && textPart.body.data) {
        body = decodeBase64(textPart.body.data);
      } else if (htmlPart && htmlPart.body && htmlPart.body.data) {
        body = decodeBase64(htmlPart.body.data);
        // Strip HTML tags for display
        body = stripHtmlTags(body);
      }
      // Recursive check for nested parts
      else {
        for (const part of payload.parts) {
          if (part.parts) {
            const nestedBody = extractMessageBody(part);
            if (nestedBody) {
              body = nestedBody;
              break;
            }
          }
        }
      }
    }

    return body || '';

  } catch (error) {
    console.error('Error extracting message body:', error);
    return '';
  }
}

/**
 * Decode base64 URL-safe string
 * @param {string} str - Base64 URL-safe string
 * @returns {string} Decoded string
 */
function decodeBase64(str) {
  try {
    // Convert base64url to base64
    const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
    // Decode
    const decoded = atob(base64);
    // Handle UTF-8
    return decodeURIComponent(escape(decoded));
  } catch (error) {
    console.error('Error decoding base64:', error);
    return str;
  }
}

/**
 * Strip HTML tags from text
 * @param {string} html - HTML string
 * @returns {string} Plain text
 */
function stripHtmlTags(html) {
  const temp = document.createElement('div');
  temp.innerHTML = html;
  return temp.textContent || temp.innerText || '';
}

/**
 * Clean email body to remove quoted text and email formatting
 * Makes the message look more like a chat message (WhatsApp-style)
 * @param {string} body - Raw email body
 * @returns {string} Cleaned message body
 */
function cleanEmailBody(body) {
  if (!body) return '';

  let cleaned = body;

  // First, decode HTML entities
  cleaned = decodeHtmlEntities(cleaned);

  // Remove inline styles and HTML structure
  // Remove <div>, <style>, inline styles, etc.
  cleaned = cleaned.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  cleaned = cleaned.replace(/<div[^>]*>/gi, '\n');
  cleaned = cleaned.replace(/<\/div>/gi, '');
  cleaned = cleaned.replace(/<span[^>]*>/gi, '');
  cleaned = cleaned.replace(/<\/span>/gi, '');
  cleaned = cleaned.replace(/<p[^>]*>/gi, '\n');
  cleaned = cleaned.replace(/<\/p>/gi, '');
  cleaned = cleaned.replace(/<br\s*\/?>/gi, '\n');
  cleaned = cleaned.replace(/<[^>]+>/g, ''); // Remove all remaining HTML tags

  // Remove everything after common email reply separators (including the separator itself)
  const separators = [
    // English patterns
    /On .+?wrote:/is,  // "On Thu, Feb 12, 2026 at 12:09 John Doe <email@example.com> wrote:"
    /\d{4}-\d{2}-\d{2} .+?<.+?@.+?>.*?wrote:/is,  // Date-based separators with "wrote:"
    /-{3,}\s*Original Message\s*-{3,}/i,  // "--- Original Message ---"
    /_{3,}\s*From:/i,  // "_____ From:"
    /From:.+?Sent:.+?To:/s,  // Email headers

    // Turkish patterns - VERY aggressive patterns for Turkish date formats
    // Pattern: "adresine sahip kullanıcı 12 Şub 2026 Per, 19:58 tarihinde şunu yazdı:"
    /adresine\s+sahip\s+kullanıcı[\s\S]*?tarihinde\s+şunu\s+yazdı:/is,

    // Pattern: "Name <email>, DD Mmm YYYY ... tarihinde şunu yazdı:"
    /.+?<.+?@.+?>,?\s*\d{1,2}\s+\w+\s+\d{4}.*?tarihinde\s+şunu\s+yazdı:/is,

    // Pattern: "DD Mmm YYYY Day, HH:MM tarihinde şunu yazdı:"
    /\d{1,2}\s+\w+\s+\d{4}\s+\w+,\s*\d{1,2}:\d{2}.*?tarihinde\s+şunu\s+yazdı:/is,

    // Pattern: "Name <email>, DD.MM.YYYY ... tarihinde:"
    /.+?<.+?@.+?>,?\s*\d{1,2}\.\d{1,2}\.\d{4}.*?tarihinde:/is,

    // Pattern: "DD Mmm YYYY ... tarihinde şunu yazdı:"
    /\d{1,2}\s+\w+\s+\d{4}.*?tarihinde\s+şunu\s+yazdı:/is,

    // Pattern: "DD.MM.YYYY ... tarihinde:"
    /\d{1,2}\.\d{1,2}\.\d{4}.*?tarihinde:/is,

    // More generic patterns for email headers in quoted text
    /<.+?@.+?>,?\s+\d{1,2}/is,  // Any email address followed by a date number

    // Generic "tarihinde şunu yazdı" pattern (catch-all)
    /.*?tarihinde\s+şunu\s+yazdı:/is,
  ];

  for (const separator of separators) {
    const match = cleaned.match(separator);
    if (match) {
      cleaned = cleaned.substring(0, match.index);
      break;
    }
  }

  // Remove lines that start with > (quoted text)
  cleaned = cleaned
    .split('\n')
    .filter(line => !line.trim().startsWith('>'))
    .join('\n');

  // Remove lines that contain email addresses in angle brackets (often metadata)
  cleaned = cleaned
    .split('\n')
    .filter(line => {
      // Keep the line if it doesn't look like email metadata
      const trimmedLine = line.trim();
      // Remove lines that are just email addresses or names with email addresses
      if (/<[^>]+@[^>]+>/.test(trimmedLine) && trimmedLine.length < 100) {
        return false;
      }
      // Remove lines that look like email client formatting
      if (/^(font-family|font-size|color|background|margin|padding):/i.test(trimmedLine)) {
        return false;
      }
      return true;
    })
    .join('\n');

  // Remove CSS-like properties that may have leaked through
  cleaned = cleaned.replace(/font-family:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/font-size:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/color:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/background[^:]*:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/margin[^:]*:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/padding[^:]*:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/width:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/height:\s*[^;]+;?/gi, '');
  cleaned = cleaned.replace(/display:\s*[^;]+;?/gi, '');

  // Remove common email footer patterns
  // These patterns identify typical email template footers
  const footerPatterns = [
    // "Uygulamayı Şimdi İndir" and similar download prompts
    /Uygulamayı\s+Şimdi\s+İndir[\s\S]*$/i,
    /Download\s+the\s+App[\s\S]*$/i,

    // Social media links section
    /Web\s+Mail\s+Instagram\s+Whatsapp[\s\S]*$/i,
    /Facebook\s+Twitter\s+Instagram[\s\S]*$/i,

    // Address blocks (often starts with emoji or "Address:")
    /📍[\s\S]*$/,
    /Address:[\s\S]*$/i,
    /Adres:[\s\S]*$/i,

    // Unsubscribe links
    /Bu\s+e-postaları\s+almak\s+istemiyorsanız[\s\S]*$/i,
    /abonelikten\s+çıkabilirsiniz[\s\S]*$/i,
    /To\s+unsubscribe[\s\S]*$/i,
    /click\s+here\s+to\s+unsubscribe[\s\S]*$/i,

    // Common button text (appears after main content)
    /National CRM'yi Keşfet[\s\S]*$/i,
    /Learn\s+More[\s\S]*$/i,
    /Get\s+Started[\s\S]*$/i,
  ];

  for (const pattern of footerPatterns) {
    const match = cleaned.match(pattern);
    if (match) {
      cleaned = cleaned.substring(0, match.index);
      // Keep searching for more patterns in case there are nested footers
    }
  }

  // Remove lines that contain only common footer keywords
  cleaned = cleaned
    .split('\n')
    .filter(line => {
      const trimmedLine = line.trim();

      // Remove lines with only social media names
      if (/^(Web|Mail|Instagram|Facebook|Twitter|Whatsapp|LinkedIn)$/i.test(trimmedLine)) {
        return false;
      }

      // Remove lines with app store names
      if (/^(App\s+Store|Google\s+Play|Download)$/i.test(trimmedLine)) {
        return false;
      }

      // Remove lines with only emojis or numbers
      if (/^[\p{Emoji}\s\d]+$/u.test(trimmedLine)) {
        return false;
      }

      return true;
    })
    .join('\n');

  // Remove excessive blank lines (more than 1 consecutive for cleaner look)
  cleaned = cleaned.replace(/\n{2,}/g, '\n');

  // Remove leading/trailing whitespace from each line
  cleaned = cleaned.split('\n').map(line => line.trim()).join('\n');

  // Trim whitespace
  cleaned = cleaned.trim();

  return cleaned;
}

/**
 * Decode HTML entities like &lt; &gt; &amp; etc.
 * @param {string} text - Text with HTML entities
 * @returns {string} Decoded text
 */
function decodeHtmlEntities(text) {
  const entities = {
    '&lt;': '<',
    '&gt;': '>',
    '&amp;': '&',
    '&quot;': '"',
    '&#39;': "'",
    '&nbsp;': ' '
  };

  return text.replace(/&[^;]+;/g, match => entities[match] || match);
}

/**
 * Decode MIME encoded-word (RFC 2047) for Turkish characters (=?UTF-8?B?...?=)
 */
function fixMangledUtf8(str) {
  if (!str) return str;
  // Check if string contains typical mangled UTF-8 indicators like Ä°, Ãœ, Åž, etc.
  if (!/[ÄÅÃ]/u.test(str)) return str;
  try {
    var bytes = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code === 0x160) code = 0x8A;
      else if (code === 0x152) code = 0x8C;
      else if (code === 0x17D) code = 0x8E;
      else if (code === 0x161) code = 0x9A;
      else if (code === 0x153) code = 0x9C;
      else if (code === 0x17E) code = 0x9E;
      else if (code === 0x178) code = 0x9F;
      else if (code === 0x20AC) code = 0x80;
      else if (code === 0x201A) code = 0x82;
      else if (code === 0x192) code = 0x83;
      else if (code === 0x201E) code = 0x84;
      else if (code === 0x2026) code = 0x85;
      else if (code === 0x2020) code = 0x86;
      else if (code === 0x2021) code = 0x87;
      else if (code === 0x2C6) code = 0x88;
      else if (code === 0x2030) code = 0x89;
      else if (code === 0x2039) code = 0x8B;
      else if (code === 0x2018) code = 0x91;
      else if (code === 0x2019) code = 0x92;
      else if (code === 0x201C) code = 0x93;
      else if (code === 0x201D) code = 0x94;
      else if (code === 0x2022) code = 0x95;
      else if (code === 0x2013) code = 0x96;
      else if (code === 0x2014) code = 0x97;
      else if (code === 0x2DC) code = 0x98;
      else if (code === 0x2122) code = 0x99;
      else if (code === 0x203A) code = 0x9B;
      bytes[i] = code & 0xFF;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    return str;
  }
}

function decodeMimeEncodedWord(str) {
  if (!str) return str;
  var decoded = str;
  if (str.indexOf('=?') !== -1) {
    var cleanStr = str.replace(/\r?\n\s+/g, ' ');
    var joined = cleanStr.replace(/\?=\s+=\?/g, '?==?');
    decoded = joined.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/gi, function(match, charset, encoding, text) {
      try {
        var charsetStr = charset.replace(/['"]/g, '').toLowerCase();
        if (charsetStr === 'utf8') charsetStr = 'utf-8';
        
        if (encoding.toUpperCase() === 'B') {
          var bin = atob(text);
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return new TextDecoder(charsetStr).decode(bytes);
        } else if (encoding.toUpperCase() === 'Q') {
          var qp = text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, function(m, hex) { return String.fromCharCode(parseInt(hex, 16)); });
          var bytes2 = new Uint8Array(qp.length);
          for (var j = 0; j < qp.length; j++) bytes2[j] = qp.charCodeAt(j);
          return new TextDecoder(charsetStr).decode(bytes2);
        }
      } catch (e) {
        try {
          if (encoding.toUpperCase() === 'B') {
            return decodeURIComponent(escape(atob(text)));
          }
        } catch(e2){}
      }
      return match;
    });
  }
  
  // Her durumda bozulmuş UTF-8'i düzeltelim (Örn: Ä°brahim -> İbrahim)
  return fixMangledUtf8(decoded);
}

/**
 * Parse email address to extract name and email
 * @param {string} emailString - Email string (e.g., "John Doe <john@example.com>")
 * @returns {Object} Object with name and email
 */
function parseEmailAddress(emailString) {
  if (!emailString) {
    return { name: '', email: '', display: '' };
  }

  // Decode MIME encoded-words first (fixes Turkish characters: Ibrahim->Ibrahim, etc.)
  const decoded = decodeMimeEncodedWord(emailString);

  // Match pattern: "Name <email@example.com>" or just "email@example.com"
  const match = decoded.match(/^(.*?)\s*<(.+?)>$|^(.+)$/);

  if (match) {
    if (match[2]) {
      // Format: "Name <email>"
      const name = match[1].trim().replace(/^["']|["']$/g, ''); // Remove quotes
      const email = match[2].trim();
      return {
        name: name,
        email: email,
        display: name || email
      };
    } else {
      // Format: "email"
      const email = match[3].trim();
      return {
        name: '',
        email: email,
        display: email
      };
    }
  }

  return { name: '', email: decoded, display: decoded };
}

/**
 * Group messages by Gmail thread ID
 * @param {Array} messages - Array of message objects
 * @returns {Array} Array of grouped message threads
 */
export function groupMessagesByThread(messages) {
  const threads = new Map();

  messages.forEach(message => {
    // Use Gmail's native threadId for grouping
    const threadId = message.threadId;

    if (!threads.has(threadId)) {
      threads.set(threadId, {
        threadId: threadId,
        subject: message.subject,
        messages: [],
        messageCount: 0,
        latestDate: message.date,
        latestFrom: message.from
      });
    }

    const thread = threads.get(threadId);
    thread.messages.push(message);
    thread.messageCount++;

    // Update latest date and from
    if (message.date > thread.latestDate) {
      thread.latestDate = message.date;
      thread.latestFrom = message.from;
    }

    // Keep the most recent subject (without Re: prefix if possible)
    if (!thread.subject.startsWith('Re:') && message.subject.startsWith('Re:')) {
      // Keep current subject
    } else if (thread.subject.startsWith('Re:') && !message.subject.startsWith('Re:')) {
      // Use this subject instead
      thread.subject = message.subject;
    } else if (message.date > thread.latestDate) {
      // Use latest subject
      thread.subject = message.subject;
    }
  });

  // Convert map to array and sort by latest date
  const threadArray = Array.from(threads.values());
  threadArray.sort((a, b) => b.latestDate - a.latestDate);

  // Sort messages within each thread by date (oldest first)
  threadArray.forEach(thread => {
    thread.messages.sort((a, b) => a.date - b.date);
  });

  return threadArray;
}

// Keep the old function name for backwards compatibility
export const groupMessagesBySubject = groupMessagesByThread;

/**
 * Normalize email subject for threading
 * @param {string} subject - Email subject
 * @returns {string} Normalized subject
 */
function normalizeSubject(subject) {
  if (!subject) return '(No Subject)';

  // Remove Re:, Fwd:, Fw:, etc.
  let normalized = subject
    .replace(/^(Re|RE|Fwd|FWD|Fw|FW):\s*/gi, '')
    .trim();

  // Remove extra spaces
  normalized = normalized.replace(/\s+/g, ' ');

  return normalized || '(No Subject)';
}

/**
 * Search messages by query
 * @param {string} organizationId - Organization ID
 * @param {string} searchQuery - Search query
 * @returns {Array} Array of matching messages
 */
export async function searchGmailMessages(organizationId, searchQuery) {
  try {
    return await fetchGmailMessages(organizationId, {
      maxResults: 50,
      query: searchQuery
    });
  } catch (error) {
    console.error('Error searching Gmail messages:', error);
    throw error;
  }
}

/**
 * Get messages from a specific sender
 * @param {string} organizationId - Organization ID
 * @param {string} senderEmail - Sender email address
 * @returns {Array} Array of messages from sender
 */
export async function getMessagesFromSender(organizationId, senderEmail) {
  try {
    return await fetchGmailMessages(organizationId, {
      maxResults: 50,
      query: `from:${senderEmail}`
    });
  } catch (error) {
    console.error('Error fetching messages from sender:', error);
    throw error;
  }
}

/**
 * Get messages to a specific recipient
 * @param {string} organizationId - Organization ID
 * @param {string} recipientEmail - Recipient email address
 * @returns {Array} Array of messages to recipient
 */
export async function getMessagesToRecipient(organizationId, recipientEmail) {
  try {
    return await fetchGmailMessages(organizationId, {
      maxResults: 50,
      query: `to:${recipientEmail}`
    });
  } catch (error) {
    console.error('Error fetching messages to recipient:', error);
    throw error;
  }
}

/**
 * Get messages related to an organization (by email domain or specific email)
 * Fetches complete threads with all messages
 * @param {string} organizationId - Organization ID
 * @param {string} organizationEmail - Organization email or domain
 * @returns {Array} Array of messages
 */
export async function getOrganizationMessages(organizationId, organizationEmail) {
  try {
    const client = await getGmailApiClient(organizationId);

    // Search for threads (not individual messages) from or to this email
    const query = `(from:${organizationEmail} OR to:${organizationEmail})`;

    console.log('Fetching Gmail threads for:', organizationEmail);

    // Build query parameters - use threads.list instead of messages.list
    const params = new URLSearchParams({
      maxResults: '100', // Fetch up to 100 threads
      q: query
    });

    // Fetch thread list
    const listResponse = await fetch(`${GMAIL_API_BASE}/threads?${params}`, {
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!listResponse.ok) {
      const errorData = await listResponse.json();
      throw new Error(`Failed to fetch threads: ${errorData.error?.message || listResponse.statusText}`);
    }

    const listData = await listResponse.json();
    const threads = listData.threads || [];

    if (threads.length === 0) {
      console.log('No threads found');
      return [];
    }

    console.log(`Found ${threads.length} threads, fetching full thread details...`);

    // Fetch complete thread details (with ALL messages in each thread)
    const threadPromises = threads.map(thread =>
      fetchThreadDetails(client.accessToken, thread.id)
    );

    const fullThreads = await Promise.all(threadPromises);

    // Flatten all messages from all threads into a single array
    const allMessages = [];
    fullThreads.forEach(thread => {
      if (thread && thread.messages) {
        thread.messages.forEach(msg => {
          allMessages.push(msg);
        });
      }
    });

    console.log(`Successfully fetched ${allMessages.length} total messages from ${threads.length} threads`);
    return allMessages;

  } catch (error) {
    console.error('Error fetching organization messages:', error);
    throw error;
  }
}

/**
 * Fetch complete thread details with all messages
 * @param {string} accessToken - Gmail API access token
 * @param {string} threadId - Thread ID
 * @returns {Object|null} Thread object with all messages or null if failed
 */
async function fetchThreadDetails(accessToken, threadId) {
  try {
    const response = await fetch(`${GMAIL_API_BASE}/threads/${threadId}?format=full`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      console.warn(`Failed to fetch thread ${threadId}`);
      return null;
    }

    const threadData = await response.json();

    // Parse all messages in the thread
    const parsedMessages = threadData.messages.map(msg => parseMessage(msg)).filter(m => m !== null);

    return {
      id: threadData.id,
      messages: parsedMessages
    };

  } catch (error) {
    console.warn(`Error fetching thread ${threadId}:`, error);
    return null;
  }
}

/**
 * Selection Management Functions
 */

// Store for selected messages
let selectedMessageIds = new Set();

/**
 * Get all selected message IDs
 * @returns {Array} Array of selected message IDs
 */
export function getSelectedMessages() {
  return Array.from(selectedMessageIds);
}

/**
 * Add a message to selection
 * @param {string} messageId - Message ID to select
 */
export function selectMessage(messageId) {
  selectedMessageIds.add(messageId);
}

/**
 * Remove a message from selection
 * @param {string} messageId - Message ID to deselect
 */
export function deselectMessage(messageId) {
  selectedMessageIds.delete(messageId);
}

/**
 * Select all messages
 * @param {Array} messages - Array of message objects
 */
export function selectAllMessages(messages) {
  messages.forEach(msg => selectedMessageIds.add(msg.id));
}

/**
 * Clear all selections
 */
export function clearSelection() {
  selectedMessageIds.clear();
}

/**
 * Check if a message is selected
 * @param {string} messageId - Message ID
 * @returns {boolean} True if selected
 */
export function isMessageSelected(messageId) {
  return selectedMessageIds.has(messageId);
}

/**
 * Get count of selected messages
 * @returns {number} Number of selected messages
 */
export function getSelectedCount() {
  return selectedMessageIds.size;
}

/**
 * Toggle message selection
 * @param {string} messageId - Message ID
 * @returns {boolean} New selection state
 */
export function toggleMessageSelection(messageId) {
  if (selectedMessageIds.has(messageId)) {
    selectedMessageIds.delete(messageId);
    return false;
  } else {
    selectedMessageIds.add(messageId);
    return true;
  }
}

/**
 * Send a reply to a thread
 * @param {string} organizationId - Organization ID
 * @param {string} threadId - Thread ID to reply to
 * @param {string} subject - Email subject
 * @param {string} body - Email body (HTML)
 * @param {string} toEmail - Recipient email
 * @param {string} replyToMessageId - Original message ID to reply to
 * @returns {Object} Sent message details
 */
export async function sendReplyToThread(organizationId, threadId, subject, body, toEmail, replyToMessageId) {
  try {
    const client = await getGmailApiClient(organizationId);

    console.log('Sending reply to thread:', threadId);

    // Encode subject for Turkish characters (MIME Encoded-Word)
    function encodeMimeWord(text) {
      const encoded = btoa(unescape(encodeURIComponent(text)));
      return `=?UTF-8?B?${encoded}?=`;
    }

    const encodedSubject = encodeMimeWord(subject);

    // Fetch sender info to construct From header (prevents Turkish char corruption)
    const user = auth.currentUser;
    const connection = getGmailConnection(organizationId);
    const senderEmail = connection?.email || user?.email;
    let displayName = user?.displayName || '';
    try {
      const userDocRef = doc(db, 'users', organizationId);
      const userDocSnap = await getDoc(userDocRef);
      if (userDocSnap.exists()) {
        const userData = userDocSnap.data();
        displayName = userData.displayName || `${userData.firstName || ''} ${userData.lastName || ''}`.trim() || displayName;
      }
    } catch (err) {
      console.warn('Error fetching user display name from Firestore:', err);
    }
    
    // Fix any mangled characters in the display name (e.g. Ä°brahim -> İbrahim)
    displayName = fixMangledUtf8(displayName);

    let fromHeader = '';
    if (senderEmail) {
      if (displayName) {
        fromHeader = `From: ${encodeMimeWord(displayName)} <${senderEmail}>`;
      } else {
        fromHeader = `From: ${senderEmail}`;
      }
    }

    // Create email message in RFC 2822 format
    const emailLines = [
      `To: ${toEmail}`,
    ];
    if (fromHeader) {
      emailLines.push(fromHeader);
    }
    emailLines.push(
      `Subject: ${encodedSubject}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      'MIME-Version: 1.0'
    );

    // Add In-Reply-To and References headers for threading
    if (replyToMessageId) {
      emailLines.push(`In-Reply-To: ${replyToMessageId}`);
      emailLines.push(`References: ${replyToMessageId}`);
    }

    emailLines.push(''); // Empty line between headers and body
    emailLines.push(body);

    const email = emailLines.join('\r\n');

    // Encode email in base64url format
    const encodedMessage = btoa(unescape(encodeURIComponent(email)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    // Send the message
    const response = await fetch(`${GMAIL_API_BASE}/messages/send`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        raw: encodedMessage,
        threadId: threadId
      })
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(`Failed to send message: ${errorData.error?.message || response.statusText}`);
    }

    const sentMessage = await response.json();
    console.log('Reply sent successfully:', sentMessage.id);

    return {
      success: true,
      messageId: sentMessage.id,
      threadId: sentMessage.threadId
    };

  } catch (error) {
    console.error('Error sending reply:', error);
    throw error;
  }
}

/**
 * Fetch Gmail drafts
 * @param {string} organizationId - Organization ID
 * @returns {Array} Array of draft objects
 */
export async function fetchGmailDrafts(organizationId) {
  try {
    const client = await getGmailApiClient(organizationId);

    console.log('Fetching Gmail drafts...');

    // Fetch draft list
    const listResponse = await fetch(`${GMAIL_API_BASE}/drafts?maxResults=100`, {
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!listResponse.ok) {
      const errorData = await listResponse.json();
      throw new Error(`Failed to fetch drafts: ${errorData.error?.message || listResponse.statusText}`);
    }

    const listData = await listResponse.json();
    const draftIds = listData.drafts || [];

    if (draftIds.length === 0) {
      console.log('No drafts found');
      return [];
    }

    console.log(`Found ${draftIds.length} drafts, fetching details...`);

    // Fetch details for each draft (in parallel)
    const draftPromises = draftIds.map(draft =>
      fetchDraftDetails(client.accessToken, draft.id)
    );

    const drafts = await Promise.all(draftPromises);

    // Filter out any failed fetches
    const validDrafts = drafts.filter(draft => draft !== null);

    console.log(`Successfully fetched ${validDrafts.length} drafts`);
    return validDrafts;

  } catch (error) {
    console.error('Error fetching Gmail drafts:', error);
    throw error;
  }
}

/**
 * Fetch details for a specific draft
 * @param {string} accessToken - Gmail API access token
 * @param {string} draftId - Draft ID
 * @returns {Object|null} Draft object or null if failed
 */
async function fetchDraftDetails(accessToken, draftId) {
  try {
    const response = await fetch(`${GMAIL_API_BASE}/drafts/${draftId}?format=full`, {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      console.warn(`Failed to fetch draft ${draftId}`);
      return null;
    }

    const data = await response.json();
    return parseDraft(data);

  } catch (error) {
    console.warn(`Error fetching draft ${draftId}:`, error);
    return null;
  }
}

/**
 * Parse Gmail API draft data into a readable format
 * @param {Object} rawDraft - Raw draft data from Gmail API
 * @returns {Object} Parsed draft object
 */
function parseDraft(rawDraft) {
  try {
    const message = rawDraft.message;
    const headers = message.payload.headers;

    // Extract headers
    const getHeader = (name) => {
      const header = headers.find(h => h.name.toLowerCase() === name.toLowerCase());
      return header ? header.value : '';
    };

    const subject = decodeMimeEncodedWord(getHeader('Subject')) || '(No Subject)';
    const to = getHeader('To');
    const from = getHeader('From');

    // Extract body
    const body = extractMessageBody(message.payload);

    return {
      id: rawDraft.id,
      messageId: message.id,
      subject: subject,
      to: parseEmailAddress(to),
      from: parseEmailAddress(from),
      body: body,
      bodyHtml: extractMessageBodyHtml(message.payload),
      snippet: message.snippet || ''
    };

  } catch (error) {
    console.error('Error parsing draft:', error);
    return null;
  }
}

/**
 * Extract HTML message body from payload
 * @param {Object} payload - Message payload
 * @returns {string} Message body HTML
 */
function extractMessageBodyHtml(payload) {
  try {
    let body = '';

    // Check if payload has body data directly
    if (payload.body && payload.body.data) {
      body = decodeBase64(payload.body.data);
    }
    // Check if payload has parts
    else if (payload.parts && payload.parts.length > 0) {
      // Try to find text/html part
      const htmlPart = payload.parts.find(part => part.mimeType === 'text/html');
      const textPart = payload.parts.find(part => part.mimeType === 'text/plain');

      if (htmlPart && htmlPart.body && htmlPart.body.data) {
        body = decodeBase64(htmlPart.body.data);
      } else if (textPart && textPart.body && textPart.body.data) {
        body = decodeBase64(textPart.body.data);
      }
      // Recursive check for nested parts
      else {
        for (const part of payload.parts) {
          if (part.parts) {
            const nestedBody = extractMessageBodyHtml(part);
            if (nestedBody) {
              body = nestedBody;
              break;
            }
          }
        }
      }
    }

    return body || '';

  } catch (error) {
    console.error('Error extracting message body HTML:', error);
    return '';
  }
}

/**
 * Send a draft
 * @param {string} organizationId - Organization ID
 * @param {string} draftId - Draft ID to send
 * @returns {Object} Sent message details
 */
export async function sendDraft(organizationId, draftId) {
  try {
    const client = await getGmailApiClient(organizationId);

    console.log('Sending draft:', draftId);

    // Send the draft
    const response = await fetch(`${GMAIL_API_BASE}/drafts/send`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: draftId
      })
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(`Failed to send draft: ${errorData.error?.message || response.statusText}`);
    }

    const sentMessage = await response.json();
    console.log('Draft sent successfully:', sentMessage.id);

    return {
      success: true,
      messageId: sentMessage.id,
      threadId: sentMessage.threadId
    };

  } catch (error) {
    console.error('Error sending draft:', error);
    throw error;
  }
}

/**
 * Send a new email
 * @param {string} organizationId - Organization ID
 * @param {string} toEmail - Recipient email
 * @param {string} subject - Email subject
 * @param {string} body - Email body (HTML)
 * @param {Array} attachments - Array of {name, mimeType, data (base64), size} objects
 * @returns {Object} Result object with success status
 */
export async function sendEmail(organizationId, toEmail, subject, body, attachments = []) {
  try {
    const client = await getGmailApiClient(organizationId);

    console.log('Sending email to:', toEmail, attachments.length > 0 ? `with ${attachments.length} attachment(s)` : '');

    // Encode subject for Turkish characters (MIME Encoded-Word)
    function encodeMimeWord(text) {
      const encoded = btoa(unescape(encodeURIComponent(text)));
      return `=?UTF-8?B?${encoded}?=`;
    }

    const encodedSubject = encodeMimeWord(subject);

    // Fetch sender info to construct From header (prevents Turkish char corruption)
    const user = auth.currentUser;
    const connection = getGmailConnection(organizationId);
    const senderEmail = connection?.email || user?.email;
    let displayName = user?.displayName || '';
    try {
      const userDocRef = doc(db, 'users', organizationId);
      const userDocSnap = await getDoc(userDocRef);
      if (userDocSnap.exists()) {
        const userData = userDocSnap.data();
        displayName = userData.displayName || `${userData.firstName || ''} ${userData.lastName || ''}`.trim() || displayName;
      }
    } catch (err) {
      console.warn('Error fetching user display name from Firestore:', err);
    }
    
    // Fix any mangled characters in the display name (e.g. Ä°brahim -> İbrahim)
    displayName = fixMangledUtf8(displayName);

    let fromHeader = '';
    if (senderEmail) {
      if (displayName) {
        fromHeader = `From: ${encodeMimeWord(displayName)} <${senderEmail}>`;
      } else {
        fromHeader = `From: ${senderEmail}`;
      }
    }

    let email;
    let encodedMessage;

    if (attachments.length === 0) {
      // Simple HTML email (no attachments)
      const emailLines = [
        `To: ${toEmail}`,
      ];
      if (fromHeader) {
        emailLines.push(fromHeader);
      }
      emailLines.push(
        `Subject: ${encodedSubject}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        'MIME-Version: 1.0',
        '',
        body
      );
      email = emailLines.join('\r\n');
      encodedMessage = btoa(unescape(encodeURIComponent(email)));
    } else {
      // Multipart MIME email with attachments
      const boundary = `nationalcrm_boundary_${Date.now()}`;
      const encodedBody = btoa(unescape(encodeURIComponent(body)));

      const parts = [
        `To: ${toEmail}`,
      ];
      if (fromHeader) {
        parts.push(fromHeader);
      }
      parts.push(
        `Subject: ${encodedSubject}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodedBody
      );

      for (const att of attachments) {
        const safeName = att.name.replace(/"/g, '');
        parts.push(
          `--${boundary}`,
          `Content-Type: ${att.mimeType}; name="${safeName}"`,
          'Content-Transfer-Encoding: base64',
          `Content-Disposition: attachment; filename="${safeName}"`,
          '',
          att.data
        );
      }

      parts.push(`--${boundary}--`);
      email = parts.join('\r\n');
      // Multipart MIME is pure ASCII (base64 inside), so btoa works directly
      encodedMessage = btoa(email);
    }

    // Convert to base64url format for Gmail API
    const rawMessage = encodedMessage
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    // Send the message
    const response = await fetch(`${GMAIL_API_BASE}/messages/send`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        raw: rawMessage
      })
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(`Failed to send email: ${errorData.error?.message || response.statusText}`);
    }

    const sentMessage = await response.json();
    console.log('Email sent successfully:', sentMessage.id);

    return {
      success: true,
      messageId: sentMessage.id,
      threadId: sentMessage.threadId
    };

  } catch (error) {
    console.error('Error sending email:', error);
    throw error;
  }
}

/**
 * Delete a Gmail draft
 * @param {string} organizationId - Organization ID
 * @param {string} draftId - Draft ID to delete
 * @returns {Object} Result object with success status
 */
export async function deleteDraft(organizationId, draftId) {
  try {
    const client = await getGmailApiClient(organizationId);

    console.log('Deleting draft:', draftId);

    // Delete the draft
    const response = await fetch(`${GMAIL_API_BASE}/drafts/${draftId}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(`Failed to delete draft: ${errorData.error?.message || response.statusText}`);
    }

    console.log('Draft deleted successfully');

    return {
      success: true
    };

  } catch (error) {
    console.error('Error deleting draft:', error);
    throw error;
  }
}

export async function updateDraft(organizationId, draftId, toEmail, subject, body, attachments = []) {
  try {
    const client = await getGmailApiClient(organizationId);

    function encodeMimeWord(text) {
      const encoded = btoa(unescape(encodeURIComponent(text)));
      return `=?UTF-8?B?${encoded}?=`;
    }

    const encodedSubject = encodeMimeWord(subject);
    let email;
    let encodedMessage;

    if (attachments.length === 0) {
      const emailLines = [
        `To: ${toEmail}`,
        `Subject: ${encodedSubject}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        'MIME-Version: 1.0',
        '',
        body
      ];
      email = emailLines.join('\r\n');
      encodedMessage = btoa(unescape(encodeURIComponent(email)));
    } else {
      const boundary = `nationalcrm_boundary_${Date.now()}`;
      const encodedBody = btoa(unescape(encodeURIComponent(body)));
      const parts = [
        `To: ${toEmail}`,
        `Subject: ${encodedSubject}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodedBody
      ];
      for (const att of attachments) {
        const safeName = att.name.replace(/"/g, '');
        parts.push(
          `--${boundary}`,
          `Content-Type: ${att.mimeType}; name="${safeName}"`,
          'Content-Transfer-Encoding: base64',
          `Content-Disposition: attachment; filename="${safeName}"`,
          '',
          att.data
        );
      }
      parts.push(`--${boundary}--`);
      email = parts.join('\r\n');
      encodedMessage = btoa(email);
    }

    const rawMessage = encodedMessage
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const response = await fetch(`${GMAIL_API_BASE}/drafts/${draftId}`, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${client.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: draftId,
        message: { raw: rawMessage }
      })
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(`Failed to update draft: ${errorData.error?.message || response.statusText}`);
    }

    const updatedDraft = await response.json();
    return { success: true, draft: updatedDraft };

  } catch (error) {
    console.error('Error updating draft:', error);
    throw error;
  }
}
