import { db } from '../js/firebase-config.js';
import {
  doc,
  getDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { getCurrentUser } from '../js/auth.js';

export async function getOrganizationById(id) {
  try {
    console.log('Organizasyon getiriliyor:', id);

    const docRef = doc(db, 'organizations', id);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      console.log('Organizasyon bulundu');
      return {
        id: docSnap.id,
        ...docSnap.data()
      };
    } else {
      throw new Error('Organizasyon bulunamadı');
    }
  } catch (error) {
    console.error('Organizasyon getirme hatası:', error);
    throw error;
  }
}

export async function updateOrganization(id, organizationData) {
  try {
    console.log('Organizasyon güncelleniyor:', id);

    const currentUser = getCurrentUser();
    if (!currentUser) {
      throw new Error('Kullanıcı girişi yapılmamış');
    }

    const docRef = doc(db, 'organizations', id);

    const updatedOrganization = {
      companyName: organizationData.companyName,
      representativeName: organizationData.representativeName,
      email: organizationData.email,
      phone: organizationData.phone,
      representativeId: organizationData.representativeId,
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
      updatedBy: currentUser.uid,
      updatedAt: serverTimestamp()
    };

    await updateDoc(docRef, updatedOrganization);
    console.log('Organizasyon başarıyla güncellendi');

    return {
      id: id,
      ...updatedOrganization
    };
  } catch (error) {
    console.error('Organizasyon güncelleme hatası:', error);
    throw error;
  }
}

export async function deleteOrganization(id) {
  try {
    console.log('Organizasyon siliniyor:', id);

    const currentUser = getCurrentUser();
    if (!currentUser) {
      throw new Error('Kullanıcı girişi yapılmamış');
    }

    const docRef = doc(db, 'organizations', id);
    await deleteDoc(docRef);

    console.log('Organizasyon başarıyla silindi');
  } catch (error) {
    console.error('Organizasyon silme hatası:', error);
    throw error;
  }
}
