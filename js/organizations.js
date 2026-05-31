import { db } from './firebase-config.js';
import {
  collection,
  addDoc,
  getDocs,
  query,
  orderBy,
  serverTimestamp,
  deleteDoc,
  doc
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { getCurrentUser } from './auth.js';

export async function addOrganization(organizationData) {
  try {
    console.log('Yeni organizasyon ekleniyor...');

    const currentUser = getCurrentUser();
    if (!currentUser) {
      throw new Error('Kullanıcı girişi yapılmamış');
    }

    const organizationsRef = collection(db, 'organizations');

    const newOrganization = {
      companyName: organizationData.companyName,
      representativeName: organizationData.representativeName,
      email: organizationData.email,
      phone: organizationData.phone,
      representativeId: organizationData.representativeId,
      registeredDate: organizationData.registeredDate || serverTimestamp(),
      aboutFirm: organizationData.aboutFirm || '',
      status: organizationData.status || 'pending',
      numberOfEvents: organizationData.numberOfEvents || 0,
      commissionRate: organizationData.commissionRate || 0,
      website: organizationData.website || '',
      instagram: organizationData.instagram || '',
      facebook: organizationData.facebook || '',
      twitter: organizationData.twitter || '',
      cityId: organizationData.cityId || '',
      cityName: organizationData.cityName || '',
      districtId: organizationData.districtId || '',
      districtName: organizationData.districtName || '',
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    };

    const docRef = await addDoc(organizationsRef, newOrganization);
    console.log('Organizasyon başarıyla eklendi. ID:', docRef.id);

    return {
      id: docRef.id,
      ...newOrganization
    };
  } catch (error) {
    console.error('Organizasyon ekleme hatası:', error);
    throw error;
  }
}

export async function getOrganizations() {
  try {
    console.log('Organizasyonlar yükleniyor...');

    const organizationsRef = collection(db, 'organizations');
    const q = query(organizationsRef, orderBy('createdAt', 'desc'));
    const querySnapshot = await getDocs(q);

    const organizations = [];
    querySnapshot.forEach((doc) => {
      organizations.push({
        id: doc.id,
        ...doc.data()
      });
    });

    console.log('Toplam organizasyon sayısı:', organizations.length);
    return organizations;
  } catch (error) {
    console.error('Organizasyonlar yüklenirken hata:', error);
    throw error;
  }
}

export async function deleteOrganization(orgId) {
  try {
    const orgRef = doc(db, 'organizations', orgId);
    await deleteDoc(orgRef);
    console.log('Organizasyon silindi:', orgId);
    return true;
  } catch (error) {
    console.error('Organizasyon silme hatası:', error);
    throw error;
  }
}
