import { auth } from '../js/firebase-config.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { initSidebarGmail } from '../js/gmail-auth.js';

import { db } from '../js/firebase-config.js';
import { doc, getDoc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

export function initDashboard() {
  // Initialize Gmail Sidebar
  setTimeout(initSidebarGmail, 1000); // Small delay to ensure DOM is ready and modules loaded

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      console.log('Kullanıcı giriş yapmamış, yönlendiriliyor...');
      window.location.href = '/';
    } else {
      console.log('Kullanıcı giriş yapmış:', user.email);

      // Re-initialize sidebar on auth change (updates status if needed)
      initSidebarGmail();

      // Self-healing for Admin if doc missing
      if (user.email === 'ibrahimumitt@gmail.com') {
        try {
          const userRef = doc(db, 'users', user.uid);
          const userDoc = await getDoc(userRef);
          if (!userDoc.exists()) {
            console.log('Admin kullanıcısı için eksik kayıt oluşturuluyor...');
            await setDoc(userRef, {
              uid: user.uid,
              email: user.email,
              displayName: user.displayName || 'İbrahim Ümit TAŞ',
              firstName: 'İbrahim Ümit',
              lastName: 'TAŞ',
              role: 'admin',
              createdAt: serverTimestamp()
            });
            console.log('Admin kaydı oluşturuldu! Sayfa yenileniyor...');
            window.location.reload();
          }
        } catch (e) {
          console.error('Auto-fix error:', e);
        }
      }
    }
  });
}

export function getCurrentUser() {
  return auth.currentUser;
}
