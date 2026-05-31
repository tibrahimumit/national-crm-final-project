/**
 * Cities and Districts Module
 * Handles loading and managing city and district data
 */

let citiesData = [];
let districtsData = [];

/**
 * Load cities from JSON file
 * @returns {Promise<Array>} Array of city objects
 */
export async function loadCities() {
  try {
    if (citiesData.length > 0) {
      return citiesData;
    }

    const response = await fetch('/data/sehirler.json');
    if (!response.ok) {
      throw new Error('Şehirler yüklenemedi');
    }

    citiesData = await response.json();
    console.log(`${citiesData.length} şehir yüklendi`);
    return citiesData;
  } catch (error) {
    console.error('Şehirler yüklenirken hata:', error);
    throw error;
  }
}

/**
 * Load districts from JSON file
 * @returns {Promise<Array>} Array of district objects
 */
export async function loadDistricts() {
  try {
    if (districtsData.length > 0) {
      return districtsData;
    }

    const response = await fetch('/data/ilceler.json');
    if (!response.ok) {
      throw new Error('İlçeler yüklenemedi');
    }

    districtsData = await response.json();
    console.log(`${districtsData.length} ilçe yüklendi`);
    return districtsData;
  } catch (error) {
    console.error('İlçeler yüklenirken hata:', error);
    throw error;
  }
}

/**
 * Get all cities
 * @returns {Promise<Array>} Array of city objects
 */
export async function getCities() {
  return await loadCities();
}

/**
 * Get districts by city ID
 * @param {string} cityId - City ID
 * @returns {Promise<Array>} Array of district objects for the city
 */
export async function getDistrictsByCityId(cityId) {
  try {
    const districts = await loadDistricts();
    const filtered = districts.filter(district => district.sehir_id === cityId);
    console.log(`${filtered.length} ilçe bulundu (Şehir ID: ${cityId})`);
    return filtered;
  } catch (error) {
    console.error('İlçeler filtrelenirken hata:', error);
    throw error;
  }
}

/**
 * Get city by ID
 * @param {string} cityId - City ID
 * @returns {Promise<Object|null>} City object or null
 */
export async function getCityById(cityId) {
  try {
    const cities = await loadCities();
    return cities.find(city => city.sehir_id === cityId) || null;
  } catch (error) {
    console.error('Şehir bulunamadı:', error);
    return null;
  }
}

/**
 * Get district by ID
 * @param {string} districtId - District ID
 * @returns {Promise<Object|null>} District object or null
 */
export async function getDistrictById(districtId) {
  try {
    const districts = await loadDistricts();
    return districts.find(district => district.ilce_id === districtId) || null;
  } catch (error) {
    console.error('İlçe bulunamadı:', error);
    return null;
  }
}

/**
 * Search cities by name
 * @param {string} searchTerm - Search term
 * @returns {Promise<Array>} Array of matching city objects
 */
export async function searchCities(searchTerm) {
  try {
    const cities = await loadCities();
    const term = searchTerm.toLocaleLowerCase('tr-TR').trim();

    if (!term) {
      return cities;
    }

    return cities.filter(city =>
      city.sehir_adi.toLocaleLowerCase('tr-TR').includes(term)
    );
  } catch (error) {
    console.error('Şehir aramasında hata:', error);
    return [];
  }
}

/**
 * Search districts by name (within a city if cityId provided)
 * @param {string} searchTerm - Search term
 * @param {string} cityId - Optional city ID to filter by
 * @returns {Promise<Array>} Array of matching district objects
 */
export async function searchDistricts(searchTerm, cityId = null) {
  try {
    let districts = await loadDistricts();

    // Filter by city if provided
    if (cityId) {
      districts = districts.filter(district => district.sehir_id === cityId);
    }

    const term = searchTerm.toLocaleLowerCase('tr-TR').trim();

    if (!term) {
      return districts;
    }

    return districts.filter(district =>
      district.ilce_adi.toLocaleLowerCase('tr-TR').includes(term)
    );
  } catch (error) {
    console.error('İlçe aramasında hata:', error);
    return [];
  }
}
