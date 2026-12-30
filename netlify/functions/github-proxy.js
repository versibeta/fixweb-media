
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const ADMIN_EMAIL = "fixwebindo@gmail.com";

function getFirebaseAdmin() {
  if (getApps().length) return getApps()[0];

  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return initializeApp({
    credential: cert(serviceAccount)
  });
}

export default async (req) => {
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed" }),
      { status: 405 }
    );
  }

  try {
    getFirebaseAdmin();

    const authHeader = req.headers.get("authorization") || "";
    const idToken = authHeader.replace(/^Bearer\s+/i, "");

    if (!idToken) {
      return new Response(
        JSON.stringify({ error: "Login diperlukan" }),
        { status: 401 }
      );
    }

    const decoded = await getAuth().verifyIdToken(idToken);

    if (
      !decoded.email ||
      decoded.email.toLowerCase() !== ADMIN_EMAIL
    ) {
      return new Response(
        JSON.stringify({ error: "Akses Admin ditolak" }),
        { status: 403 }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: "Admin terverifikasi",
        email: decoded.email
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" }
      }
    );

  } catch (error) {
    return new Response(
      JSON.stringify({
        error: "Verifikasi gagal",
        detail: error.message
      }),
      { status: 401 }
    );
  }
};
