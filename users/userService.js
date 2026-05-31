import { db, auth } from '../js/firebase-config.js';
import {
    collection,
    getDocs,
    addDoc,
    deleteDoc,
    doc,
    setDoc,
    updateDoc,
    query,
    orderBy,
    where,
    getDoc,
    serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import {
    initializeApp
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import {
    getAuth,
    createUserWithEmailAndPassword,
    signOut
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';

// Import config to initialize secondary app
import { firebaseConfig } from '../js/firebase-config.js';

const USERS_COLLECTION = 'users';

// Secondary app for creating users without logging out
let secondaryApp = null;
let secondaryAuth = null;

function getSecondaryAuth() {
    if (!secondaryAuth) {
        // Initialize a secondary app with a unique name
        secondaryApp = initializeApp(firebaseConfig, "SecondaryApp");
        secondaryAuth = getAuth(secondaryApp);
    }
    return secondaryAuth;
}

export async function getAllUsers() {
    try {
        const q = query(collection(db, USERS_COLLECTION), orderBy('createdAt', 'desc'));
        const querySnapshot = await getDocs(q);
        const users = [];
        querySnapshot.forEach((doc) => {
            users.push({ id: doc.id, ...doc.data() });
        });
        return users;
    } catch (error) {
        console.error("Kullanıcılar getirilirken hata:", error);
        throw error;
    }
}

export async function getRepresentatives() {
    try {
        const q = query(
            collection(db, USERS_COLLECTION),
            where('isRepresentative', '==', true)
        );
        const querySnapshot = await getDocs(q);
        const representatives = [];
        querySnapshot.forEach((doc) => {
            representatives.push({ id: doc.id, ...doc.data() });
        });

        // Sort by displayName client-side to avoid composite index requirement
        representatives.sort((a, b) => {
            const nameA = (a.displayName || `${a.firstName} ${a.lastName}`).toLowerCase();
            const nameB = (b.displayName || `${b.firstName} ${b.lastName}`).toLowerCase();
            return nameA.localeCompare(nameB, 'tr');
        });

        return representatives;
    } catch (error) {
        console.error("Temsilciler getirilirken hata:", error);
        throw error;
    }
}

export async function createUser(userData) {
    try {
        const { email, password, firstName, lastName, role } = userData;
        const displayName = `${firstName} ${lastName}`;

        // 1. Create User in Authentication (using secondary app)
        const secAuth = getSecondaryAuth();
        const userCredential = await createUserWithEmailAndPassword(secAuth, email, password);
        const user = userCredential.user;

        // Sign out specifically from the secondary app to keep it clean,
        // though strictly not necessary as it doesn't affect main auth
        await signOut(secAuth);

        // 2. Create User Document in Firestore (using main db instance)
        await setDoc(doc(db, USERS_COLLECTION, user.uid), {
            uid: user.uid,
            email: email,
            firstName: firstName,
            lastName: lastName,
            phone: userData.phone || null, // Add phone
            displayName: displayName,
            role: role || 'user',
            isRepresentative: userData.isRepresentative || false, // Add isRepresentative
            createdAt: serverTimestamp()
        });

        return user.uid;
    } catch (error) {
        console.error("Kullanıcı oluşturulurken hata:", error);
        throw error;
    }
}

export async function updateUser(userId, updateData) {
    try {
        const userRef = doc(db, USERS_COLLECTION, userId);

        // If name changes, update displayName as well
        if (updateData.firstName || updateData.lastName) {
            // First fetch current data to get missing name part if only one provided
            if (!updateData.firstName || !updateData.lastName) {
                const docSnap = await getDoc(userRef);
                const currentData = docSnap.data();
                const firstName = updateData.firstName || currentData.firstName || '';
                const lastName = updateData.lastName || currentData.lastName || '';
                updateData.displayName = `${firstName} ${lastName}`;
            } else {
                updateData.displayName = `${updateData.firstName} ${updateData.lastName}`;
            }
        }

        // Ensure phone is updated if provided (implicit, but just checking)
        // No changes needed here.

        await updateDoc(userRef, updateData);
    } catch (error) {
        console.error("Kullanıcı güncellenirken hata:", error);
        throw error;
    }
}

export async function deleteUser(userId) {
    try {
        // Note: This only deletes from Firestore. 
        // Deleting from Auth requires Firebase Admin SDK or a Cloud Function.
        // For client-side only, we can mark as disabled or just delete from Firestore 
        // which prevents login due to our checks in auth.js.
        await deleteDoc(doc(db, USERS_COLLECTION, userId));
    } catch (error) {
        console.error("Kullanıcı silinirken hata:", error);
        throw error;
    }
}

export async function getCurrentUserRole() {
    try {
        const user = auth.currentUser;
        if (!user) return null;

        const userDoc = await getDoc(doc(db, USERS_COLLECTION, user.uid));
        if (userDoc.exists()) {
            return userDoc.data().role;
        }
        return null; // or 'user' default
    } catch (error) {
        console.error("Rol getirilirken hata:", error);
        return null;
    }
}
