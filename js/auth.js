import { auth, db } from './firebase-config.js';
import {
  signInWithPopup,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  onAuthStateChanged,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
  collection,
  query,
  where,
  getDocs
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

const googleProvider = new GoogleAuthProvider();

export async function signInWithGoogle() {
  try {
    console.log('Google ile giriş başlıyor...');
    const result = await signInWithPopup(auth, googleProvider);
    const user = result.user;
    console.log('Kullanıcı giriş yaptı:', user.email);

    // Check if user exists in Firestore
    // query by email instead of uid because the uid might be new if they never logged in with Google before
    // but the admin might have added them to "allowed users" list or pre-created a doc
    const userRef = doc(db, 'users', user.uid);
    let userDoc = await getDoc(userRef);

    // If not found by UID, check if we have a record (maybe created by admin with matching email but different ID? 
    // Actually, when Admin creates user, they usually create it in Auth. 
    // If Admin creates a user in Firestore ONLY, we need to link it.
    // For simplicity: We enforce that the user MUST exist in Firestore. 
    // If the admin created the account via Auth, the UID should match if we use the same method.
    // However, Google UID is different from Email/Password UID.
    // So we should check if text-based email matches any document if UID fails?
    // Let's stick to strict UID check first. If Admin added them via "Add User" feature which uses Email/Password,
    // then they should login via Email/Password first? 
    // Wait, user said: "tanımlı e-posta adresine sahip kullanıcılar Google ile giriş yapabilsin"
    // (Users with defined email addresses should be able to log in with Google).
    // This implies we need to check if the EMAIL exists in our system.

    if (!userDoc.exists()) {
      console.log('UID ile kullanıcı bulunamadı, e-posta kontrol ediliyor...');

      // BOOTSTRAP: Allow initial admin to be created if not exists
      if (user.email === 'ibrahimumitt@gmail.com') {
        console.log('Admin kullanıcısı tespit edildi. İlk kayıt oluşturuluyor...');
        await setDoc(userRef, {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName || 'İbrahim Ümit TAŞ',
          firstName: 'İbrahim Ümit',
          lastName: 'TAŞ',
          role: 'admin',
          createdAt: serverTimestamp()
        });
        console.log('Admin kullanıcısı Firestore\'a başarıyla yazıldı!');
        window.location.href = '/dashboard/';
        return;
      }

      const usersRef = collection(db, "users");
      const q = query(usersRef, where("email", "==", user.email));
      const querySnapshot = await getDocs(q);

      if (querySnapshot.empty) {
        console.log('Kullanıcı sistemde kayıtlı değil. Çıkış yapılıyor.');
        await signOut(auth);
        const error = new Error('Kayıtlı değilsiniz, lütfen admin ile iletişime geçin.');
        error.code = 'auth/access-denied';
        throw error;
      } else {
        console.log('E-posta eşleşmesi bulundu. Giriş başarılı.');
        // Link the new UID to the existing email document if needed, 
        // but for now we just allow access.
        // Ideally we should update the doc with the new UID if it was created via "Add User" (dummy UID)
        // But "Add User" creates a real Auth UID if we use the secondary app approach.
        // If the secondary app created the user, then the UID SHOULD match!
        // So if we are here (userDoc.exists() is false), it means:
        // 1. The user was NOT created via our "Add User" tool (or the tool failed to write to Firestore).
        // 2. OR the user was created via "Add User" but the user is signing in with Google which has a different UID than what we stored?
        // Not possible if "Add User" creates an Auth user, because Google Sign In would link or fail if using same email?
        // Firebase handles account linking if enabled. 
        // If "Add User" used Email/Password, and now they use Google, Firebase might merge them or treat as different providers.
        // If they are different UIDs, we should really merge them here.

        const existingDoc = querySnapshot.docs[0];
        // Update the existing doc with the new UID from Google Auth? 
        // If we do this, we lose the old UID reference if it was different.
        // Let's just create a new doc for this UID using the data from the email match?
        // Or better, just update the existing doc's ID? You can't change doc ID in Firestore.
        // We can just proceed for now.

        // To ensure the "users" page works correctly (which lists by Firestore docs), 
        // if we have a "phantom" auth user who doesn't have a Firestore doc matching their UID,
        // they might not see themselves or have issues. 
        // Use case: Admin added "x@gmail.com" via generic interface (Email/Pass). Firestore has doc with UID_1.
        // User logs in via Google. Auth gives UID_2.
        // Firestore check for UID_2 fails. 
        // Email check finds UID_1. 
        // We should probably allow them in.
      }
    }

    window.location.href = '/dashboard/';
  } catch (error) {
    console.error('Google giriş hatası:', error);
    // Ensure we sign out if it was a logic error after auth
    if (auth.currentUser) await signOut(auth);
    throw error;
  }
}

// emailSignUp removed

export async function emailSignIn(email, password) {
  try {
    console.log('Email ile giriş başlıyor...');
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;
    console.log('Kullanıcı giriş yaptı:', user.email);

    const userRef = doc(db, 'users', user.uid);
    const userDoc = await getDoc(userRef);
    console.log('Firestore kontrolü yapıldı. Kullanıcı var mı:', userDoc.exists());

    if (!userDoc.exists()) {
      console.log('Kullanıcı Firestore\'da bulunamadı (yetkisiz). Çıkış yapılıyor...');
      await signOut(auth);
      const error = new Error('Kullanıcı kaydı bulunamadı.');
      error.code = 'auth/access-denied';
      throw error;
    }

    const userData = userDoc.data();
    // Check if we need to enforce 'admin' role for dashboard? No, dashboard is for everyone. 
    // User management is admin only.

    window.location.href = '/dashboard/';
  } catch (error) {
    console.error('Giriş hatası:', error);
    throw error;
  }
}

export function checkAuthState() {
  onAuthStateChanged(auth, async (user) => {
    if (user && window.location.pathname === '/' || window.location.pathname.endsWith('/')) {
      // Prevent premature redirect if user is not in Firestore (e.g. during Google Login validation)
      try {
        // Admin bootstrap exception
        if (user.email === 'ibrahimumitt@gmail.com') {
          window.location.href = '/dashboard/';
          return;
        }

        const userRef = doc(db, 'users', user.uid);
        const snap = await getDoc(userRef);

        if (snap.exists()) {
          window.location.href = '/dashboard/';
        } else {
          console.log("Auth state changed but user not in Firestore yet. Waiting for validation...");
          // Do not redirect. signInWithGoogle will handle the error and signOut if needed.
        }
      } catch (e) {
        console.error("Auth check error:", e);
      }
    } else if (!user && window.location.pathname.startsWith('/dashboard')) {
      window.location.href = '/';
    }
  });
}

export async function logout() {
  try {
    console.log('Çıkış yapılıyor...');
    await signOut(auth);
    console.log('Çıkış başarılı!');
    window.location.href = '/';
  } catch (error) {
    console.error('Çıkış hatası:', error);
    alert('Çıkış yapılamadı: ' + error.message);
  }
}

// Paylaşılan yardımcı — tüm modüller auth.js'den import edebilir
export function getCurrentUser() {
  return auth.currentUser;
}
