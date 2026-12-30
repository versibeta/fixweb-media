
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

// Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyBm69rdXLn9s3Z6CpBQU0kDwZlC-0IuLBI",
  authDomain: "fixweb-media.firebaseapp.com",
  projectId: "fixweb-media",
  storageBucket: "fixweb-media.firebasestorage.app",
  messagingSenderId: "1086693877746",
  appId: "1:1086693877746:web:52ca09a2c8a1c65b3bed6b",
  measurementId: "G-VK0V9PXR1V"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Authentication
export const auth = getAuth(app);

// Google provider
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: "select_account"
});

// Login Google
export async function loginWithGoogle() {
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (error) {
    if (
      error.code === "auth/popup-blocked" ||
      error.code === "auth/popup-closed-by-user"
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }

    throw error;
  }
}

// Handle redirect login result
export async function handleGoogleRedirect() {
  return await getRedirectResult(auth);
}

// Monitor login status
export function monitorAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

// Logout
export async function logoutUser() {
  return await signOut(auth);
}
