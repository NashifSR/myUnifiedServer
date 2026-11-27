
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const { MongoClient, ServerApiVersion } = require("mongodb");
const { v2: cloudinary } = require("cloudinary");

// ============================================================
// FIREBASE ADMIN
// ============================================================

const {
  initializeApp,
  cert,
  getApps,
} = require("firebase-admin/app");

const { getAuth } = require("firebase-admin/auth");

const serviceAccount = require("./serviceAccountKey.json");

if (
  !serviceAccount ||
  !serviceAccount.project_id ||
  !serviceAccount.private_key ||
  !serviceAccount.client_email
) {
  throw new Error("Firebase service account configuration is invalid.");
}

const firebaseApp =
  getApps().length === 0
    ? initializeApp({
        credential: cert(serviceAccount),
      })
    : getApps()[0];

const firebaseAuth = getAuth(firebaseApp);

console.log("Firebase Admin initialized successfully.");

// ============================================================
// ROUTE IMPORTS
// ============================================================

const createPaymentRouter = require("./routes/payment");
const createTvetRouter = require("./routes/tvet");
const createApiFixingRouter = require("./routes/apifixing");
const createBikeRouter = require("./routes/bike");
const createAssetsRouter = require("./routes/assets");
const createForexNewsRouter = require("./routes/forexnews");

// ============================================================
// EXPRESS CONFIGURATION
// ============================================================

const app = express();

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

// ============================================================
// FIREBASE AUTHENTICATION MIDDLEWARE
// ============================================================

// Required authentication.
// Rejects requests without a valid Firebase ID token.

const verifyFirebaseToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || "";

    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        error: "Authentication token required.",
      });
    }

    const token = authHeader.substring(7).trim();

    if (!token) {
      return res.status(401).json({
        success: false,
        error: "Authentication token is empty.",
      });
    }

    const decodedToken = await firebaseAuth.verifyIdToken(token);

    req.user = decodedToken;

    return next();
  } catch (error) {
    console.error("Firebase authentication failed:", error.message);

    return res.status(401).json({
      success: false,
      error: "Invalid or expired authentication token.",
    });
  }
};

// Optional authentication.
// Requests without a token are allowed.
// If a token is supplied, it must be valid.

const optionalFirebaseAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || "";

    if (!authHeader.startsWith("Bearer ")) {
      return next();
    }

    const token = authHeader.substring(7).trim();

    if (!token) {
      return res.status(401).json({
        success: false,
        error: "Authentication token is empty.",
      });
    }

    const decodedToken = await firebaseAuth.verifyIdToken(token);

    req.user = decodedToken;

    return next();
  } catch (error) {
    console.error(
      "Optional Firebase authentication failed:",
      error.message
    );

    return res.status(401).json({
      success: false,
      error: "Invalid or expired authentication token.",
    });
  }
};

// ============================================================
// MONGODB CONFIGURATION
// ============================================================

const user = process.env.DB_USER;
const pass = process.env.DB_PASS;

if (!user || !pass) {
  throw new Error("MongoDB credentials are missing from .env");
}

// Encode credentials in case they contain special characters.

const encodedUser = encodeURIComponent(user);
const encodedPass = encodeURIComponent(pass);

const uri =
  `mongodb://${encodedUser}:${encodedPass}` +
  `@ac-1bxkpxc-shard-00-00.saudl8t.mongodb.net:27017,` +
  `ac-1bxkpxc-shard-00-01.saudl8t.mongodb.net:27017,` +
  `ac-1bxkpxc-shard-00-02.saudl8t.mongodb.net:27017/` +
  `?ssl=true&replicaSet=atlas-xbzyt6-shard-0` +
  `&authSource=admin&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

// ============================================================
// CLOUDINARY CONFIGURATION
// ============================================================

const cloudinaryConfigured = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);

if (cloudinaryConfigured) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });

  console.log(
    `Cloudinary configured successfully (${process.env.CLOUDINARY_CLOUD_NAME})`
  );
} else {
  console.warn("Cloudinary environment variables are missing.");
}

// ============================================================
// SERVER INITIALIZATION
// ============================================================

let server;
let isShuttingDown = false;

async function run() {
  try {
    // --------------------------------------------------------
    // CONNECT TO MONGODB
    // --------------------------------------------------------

    await client.connect();

    console.log("Connected to MongoDB successfully!");

    await client.db("admin").command({ ping: 1 });

    console.log("MongoDB ping successful.");

    // --------------------------------------------------------
    // DATABASES
    // --------------------------------------------------------

    const tvetDb = client.db("tvetDataBase");
    const premiumBikeServiceDb = client.db("premiumBikeWorkshop");
    const assetsDb = client.db("universalAssets");
    const forexNewsDb = client.db("forexNewsDatabase");

    // --------------------------------------------------------
    // COLLECTIONS
    // --------------------------------------------------------

    const paymentsCollection = assetsDb.collection("payments");
    const assets = assetsDb.collection("assets");

    const tvetShortQuestions = tvetDb.collection(
      "shortQuestionCollection"
    );

    const tvetMCQQuestions = tvetDb.collection(
      "multipleChoiceQuestionCollection"
    );

    const tvetCourses = tvetDb.collection("courses");

    const mcqSubmissions = tvetDb.collection(
      "mcqSubmissionCollection"
    );

    const shortSubmissions = tvetDb.collection(
      "shortSubmissionCollection"
    );

    const forexNewsCollection = forexNewsDb.collection("articles");

    // ========================================================
    // PAYMENT ROUTES
    // ========================================================

    // Firebase authentication is now passed to the payment router.

    app.use(
      "/api/payment",
      createPaymentRouter(
        paymentsCollection,
        assets,
        verifyFirebaseToken
      )
    );

    // ========================================================
    // TVET ROUTES
    // ========================================================

    app.use(
      "/api/tvet",
      createTvetRouter(
        tvetShortQuestions,
        tvetMCQQuestions,
        tvetCourses,
        mcqSubmissions,
        shortSubmissions
      )
    );

    // ========================================================
    // API FIXING ROUTES
    // ========================================================

    app.use(
      "/api/fix",
      createApiFixingRouter(tvetDb)
    );

    // ========================================================
    // BIKE WORKSHOP ROUTES
    // ========================================================

    app.use(
      "/api/bike",
      createBikeRouter(
        premiumBikeServiceDb,
        cloudinary
      )
    );

    // ========================================================
    // UNIVERSAL ASSETS ROUTES
    // ========================================================

    app.use(
      "/api/assets",
      createAssetsRouter(
        assets,
        cloudinary,
        verifyFirebaseToken,
        optionalFirebaseAuth
      )
    );

    // ========================================================
    // FOREX NEWS ROUTES
    // ========================================================

    app.use(
      "/api/forex-news",
      createForexNewsRouter(forexNewsCollection)
    );

    // ========================================================
    // HEALTH CHECK
    // ========================================================

    app.get("/", async (req, res) => {
      try {
        const [
          totalShort,
          totalMCQs,
          totalCourses,
          totalMcqSub,
          totalShortSub,
          totalGallery,
          totalAssets,
          totalPayments,
          totalForexNews,
        ] = await Promise.all([
          tvetShortQuestions.countDocuments(),
          tvetMCQQuestions.countDocuments(),
          tvetCourses.countDocuments(),
          mcqSubmissions.countDocuments(),
          shortSubmissions.countDocuments(),
          premiumBikeServiceDb
            .collection("gallery")
            .countDocuments(),
          assets.countDocuments(),
          paymentsCollection.countDocuments(),
          forexNewsCollection.countDocuments(),
        ]);

        return res.json({
          status: "Universal Engine Online",

          databases: {
            tvet: "Connected",
            premiumBikeWorkshop: "Connected",
            universalAssets: "Connected",
            forexNews: "Connected",

            cloudinary: cloudinaryConfigured
              ? "Configured"
              : "Missing configuration",

            firebaseAdmin: "Initialized",
          },

          tvetDiagnostics: {
            questions: {
              shortQuestionsCount: totalShort,
              multipleChoiceQuestionsCount: totalMCQs,
              coursesCount: totalCourses,
            },

            submissions: {
              mcqSubmissionsCount: totalMcqSub,
              writtenSubmissionsCount: totalShortSub,
            },
          },

          bikeWorkshop: {
            galleryImages: totalGallery,
          },

          universalAssets: {
            assetsCount: totalAssets,
            paymentsCount: totalPayments,
          },

          forexNews: {
            articlesCount: totalForexNews,
          },
        });
      } catch (error) {
        console.error("Health check failed:", error);

        return res.status(500).json({
          status: "Engine Error",
          error: error.message,
        });
      }
    });

    // ========================================================
    // START SERVER
    // ========================================================

    server = app.listen(PORT, () => {
      console.log("----------------------------------------");
      console.log("Universal Engine Online");
      console.log(`Server running on port ${PORT}`);
      console.log("MongoDB: Connected");
      console.log("Firebase Admin: Initialized");

      console.log(
        `Cloudinary: ${
          cloudinaryConfigured
            ? "Configured"
            : "Not configured"
        }`
      );

      console.log("----------------------------------------");
    });

  } catch (error) {
    console.error("SERVER STARTUP FAILED:", error);

    await client.close().catch(() => {});

    process.exit(1);
  }
}

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

const shutdown = async (signal) => {
  if (isShuttingDown) return;

  isShuttingDown = true;

  console.log(`${signal} received. Shutting down...`);

  try {
    // Stop accepting new requests first.

    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });

      console.log("HTTP server closed.");
    }

    // Then close MongoDB.

    await client.close();

    console.log("MongoDB connection closed.");

    process.exit(0);
  } catch (error) {
    console.error("Error during shutdown:", error);

    process.exit(1);
  }
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// ============================================================
// START APPLICATION
// ============================================================

run();
