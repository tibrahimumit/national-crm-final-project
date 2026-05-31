import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { getFirestore, getDoc, doc } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

export const firebaseConfig = {
  apiKey: "AIzaSyCPGOb0mymGkLDPLPWvlEjaJOqzw2qq8Mg",
  authDomain: "national-crm-43e0d.firebaseapp.com",
  projectId: "national-crm-43e0d",
  storageBucket: "national-crm-43e0d.firebasestorage.app",
  messagingSenderId: "741996427622",
  appId: "1:741996427622:web:ed0636596117e7c9b130a7"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

onAuthStateChanged(auth, async (user) => {
    if (user) {
        try {
            const userRef = doc(db, 'users', user.uid);
            const userDoc = await getDoc(userRef);
            if (userDoc.exists() && userDoc.data().role === 'admin') {
                document.querySelectorAll('.admin-only-menu').forEach(el => {
                    el.style.display = 'flex'; // Restore normal flex layout for sidebar items
                });
            }
        } catch (error) {
            console.error("Admin role check error:", error);
        }
    }
});
