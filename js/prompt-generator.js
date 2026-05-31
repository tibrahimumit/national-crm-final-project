/**
 * Prompt Generator - JSON Export Module
 * Generates and exports selected messages as JSON prompt file
 */

/**
 * Generate JSON prompt from organization data and selected messages
 * Simple format for AI: just user, date, and message
 * @param {Object} organizationData - Organization information
 * @param {Array} selectedMessages - Array of selected message objects
 * @returns {Object} JSON prompt object
 */
export function generatePromptJSON(organizationData, selectedMessages) {
    const exportDate = new Date().toISOString();

    // Sort messages by date (oldest first)
    const sortedMessages = [...selectedMessages].sort((a, b) => a.date - b.date);

    return {
        organization: {
            companyName: organizationData.companyName || '',
            representativeName: organizationData.representativeName || '',
            email: organizationData.email || '',
            phone: organizationData.phone || '',
            representationName: organizationData.representationName || '',
            commissionRate: organizationData.commissionRate || 0,
            status: organizationData.status || '',
            numberOfEvents: organizationData.numberOfEvents || 0,
            cityName: organizationData.cityName || '',
            districtName: organizationData.districtName || '',
            website: organizationData.website || '',
            instagram: organizationData.instagram || '',
            facebook: organizationData.facebook || '',
            twitter: organizationData.twitter || '',
            aboutFirm: organizationData.aboutFirm || ''
        },
        conversation: sortedMessages.map(msg => ({
            user: msg.from.display || msg.from.email || 'Unknown',
            date: msg.dateString || '',
            message: msg.body || msg.snippet || ''
        })),
        exportDate: exportDate,
        totalMessages: selectedMessages.length
    };
}

/**
 * Download JSON data as a file
 * @param {Object} jsonData - JSON data to download
 * @param {string} filename - Name of the file to download
 */
export function downloadJSON(jsonData, filename) {
    try {
        // Convert JSON to string with pretty formatting
        const jsonString = JSON.stringify(jsonData, null, 2);

        // Create blob
        const blob = new Blob([jsonString], { type: 'application/json' });

        // Create download link
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;

        // Trigger download
        document.body.appendChild(link);
        link.click();

        // Cleanup
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        console.log('JSON file downloaded successfully:', filename);
        return true;
    } catch (error) {
        console.error('Error downloading JSON:', error);
        throw error;
    }
}

/**
 * Generate filename for the prompt export
 * @param {string} organizationName - Name of the organization
 * @returns {string} Formatted filename
 */
export function generateFilename(organizationName) {
    // Clean organization name (remove special characters)
    const cleanName = organizationName
        .replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ\s]/g, '')
        .replace(/\s+/g, '_')
        .toLowerCase();

    // Get current date
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD format
    const timeStr = now.toTimeString().split(' ')[0].replace(/:/g, '-'); // HH-MM-SS format

    return `${cleanName}_prompt_${dateStr}_${timeStr}.json`;
}

/**
 * Export selected messages as JSON prompt file
 * @param {Object} organizationData - Organization information
 * @param {Array} selectedMessages - Array of selected message objects
 * @returns {boolean} Success status
 */
export function exportPrompt(organizationData, selectedMessages) {
    try {
        if (!selectedMessages || selectedMessages.length === 0) {
            throw new Error('Seçili mesaj bulunamadı. Lütfen en az bir mesaj seçin.');
        }

        if (!organizationData || !organizationData.companyName) {
            throw new Error('Organizasyon bilgisi bulunamadı.');
        }

        // Generate JSON
        const promptJSON = generatePromptJSON(organizationData, selectedMessages);

        // Generate filename
        const filename = generateFilename(organizationData.companyName);

        // Download file
        downloadJSON(promptJSON, filename);

        return true;
    } catch (error) {
        console.error('Error exporting prompt:', error);
        throw error;
    }
}
