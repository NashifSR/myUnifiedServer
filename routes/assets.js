const express = require("express");
const { randomUUID } = require("crypto");
const { ObjectId } = require("mongodb");
const multer = require("multer");

// ============================================================
// ASSETS ROUTER
// ============================================================

const createAssetsRouter = (
  assetsCollection,
  cloudinary,
  authenticate,
  optionalAuthenticate,
) => {
  if (typeof authenticate !== "function") {
    throw new Error(
      "Assets router requires Firebase authentication middleware.",
    );
  }

  if (typeof optionalAuthenticate !== "function") {
    throw new Error(
      "Assets router requires optional Firebase authentication middleware.",
    );
  }

  const router = express.Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 10 * 1024 * 1024,
    },
  });

  const SUPER_ADMIN_EMAIL = (
    process.env.SUPER_ADMIN_EMAIL || "tvetucep@gmail.com"
  )
    .toLowerCase()
    .trim();

  // ==========================================================
  // PROFILE UNIQUE INDEX
  // ==========================================================

  let profileIndexPromise = null;

  const ensureProfileIndex = async () => {
    if (!profileIndexPromise) {
      profileIndexPromise = assetsCollection.createIndex(
        { ownerId: 1, type: 1 },
        {
          unique: true,
          partialFilterExpression: {
            type: "user_profile",
          },
          name: "unique_user_profile_per_owner",
        },
      );
    }

    try {
      await profileIndexPromise;
    } catch (error) {
      profileIndexPromise = null;
      throw error;
    }
  };

  // ==========================================================
  // GENERAL HELPERS
  // ==========================================================

  const buildIdQuery = (assetId) => {
    if (ObjectId.isValid(assetId)) {
      return {
        $or: [{ id: assetId }, { _id: new ObjectId(assetId) }],
      };
    }

    return { id: assetId };
  };

  const normalizeEmail = (email) => {
    if (typeof email !== "string") return null;

    return email.toLowerCase().trim() || null;
  };

  const getRequester = (req) => {
    const uid = req.user?.uid || null;
    const email = normalizeEmail(req.user?.email);

    return {
      uid,
      email,
      isSuperAdmin: email === SUPER_ADMIN_EMAIL,
    };
  };

  const requireRequester = (req, res) => {
    const requester = getRequester(req);

    if (!requester.uid) {
      res.status(401).json({
        success: false,
        error: "Authentication required.",
      });

      return null;
    }

    return requester;
  };

  const parseJSON = (value, fallback = null) => {
    if (typeof value !== "string") return value;

    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  };

  const parseAssetPayload = (value) => {
    const payload = parseJSON(value, null);

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return null;
    }

    return payload;
  };

  const normalizeAccess = (access) => {
    access = parseJSON(access, access);

    if (!Array.isArray(access)) return [];

    return access
      .map((item) => ({
        email: normalizeEmail(item?.email),
        role: String(item?.role || "viewer").toLowerCase(),
      }))
      .filter((item) => item.email);
  };

  // ==========================================================
  // ACCESS CONTROL
  // ==========================================================

  const isPublicAsset = (asset) =>
    (asset.access || []).some(
      (item) =>
        normalizeEmail(item.email) === "anyone" &&
        String(item.role || "").toLowerCase() === "anyone",
    );

  const canReadAsset = (asset, requester) => {
    // Personal profiles are always private.
    if (asset.type === "user_profile") {
      return !!requester.uid && asset.ownerId === requester.uid;
    }

    // Public assets.
    if (isPublicAsset(asset)) {
      return true;
    }

    // All remaining assets require authentication.
    if (!requester.uid) {
      return false;
    }

    // UID ownership.
    if (asset.ownerId === requester.uid) {
      return true;
    }

    // Legacy email ownership.
    if (
      requester.email &&
      normalizeEmail(asset.ownerEmail) === requester.email
    ) {
      return true;
    }

    // Shared asset access.
    return (asset.access || []).some((item) => {
      const accessEmail = normalizeEmail(item.email);
      const role = String(item.role || "").toLowerCase();

      if (accessEmail === "user" && role === "user") {
        return true;
      }

      return !!requester.email && accessEmail === requester.email;
    });
  };

  const canWriteAsset = (asset, requester) => {
    // Personal profiles cannot be modified by admins
    // or other users through this generic permission system.
    if (asset.type === "user_profile") {
      return !!requester.uid && asset.ownerId === requester.uid;
    }

    // Super-admin access for generic assets.
    if (requester.isSuperAdmin) {
      return true;
    }

    // UID ownership.
    if (asset.ownerId === requester.uid) {
      return true;
    }

    // Legacy email ownership.
    if (
      requester.email &&
      normalizeEmail(asset.ownerEmail) === requester.email
    ) {
      return true;
    }

    // Explicit editor permissions.
    return (asset.access || []).some(
      (item) =>
        !!requester.email &&
        normalizeEmail(item.email) === requester.email &&
        ["admin", "editor", "owner"].includes(
          String(item.role || "").toLowerCase(),
        ),
    );
  };

  // Only the real owner (or the super admin) may change who has
  // access to an asset. Editors can change content, not sharing.
  const canManageAccess = (asset, requester) => {
    if (requester.isSuperAdmin) return true;

    if (!!requester.uid && asset.ownerId === requester.uid) return true;

    return (
      !!requester.email &&
      normalizeEmail(asset.ownerEmail) === requester.email
    );
  };

  // ==========================================================
  // BUSINESS PROFILE LINK (resolved by the server)
  // ==========================================================

  const resolveBusinessProfileId = async (type, data, requester) => {
    // Business profiles are never linked to themselves.
    if (type === "isp_business_profile") return;

    // 1) Prefer the requester's own business profile.
    const ownProfile = await assetsCollection.findOne(
      {
        type: "isp_business_profile",
        ownerId: requester.uid,
      },
      { sort: { createdAt: -1 } },
    );

    if (ownProfile) {
      data.businessProfileId = ownProfile.id || String(ownProfile._id);
      return;
    }

    // 2) Otherwise accept a client-supplied id only if it points to
    //    a business profile the requester is allowed to read.
    const suppliedId = data.businessProfileId;

    if (typeof suppliedId !== "string" || !suppliedId.trim()) {
      delete data.businessProfileId;
      return;
    }

    const suppliedProfile = await assetsCollection.findOne(
      buildIdQuery(suppliedId.trim()),
    );

    if (
      suppliedProfile &&
      suppliedProfile.type === "isp_business_profile" &&
      canReadAsset(suppliedProfile, requester)
    ) {
      data.businessProfileId =
        suppliedProfile.id || String(suppliedProfile._id);
    } else {
      delete data.businessProfileId;
    }
  };

  // ==========================================================
  // CLOUDINARY HELPERS
  // ==========================================================

  const uploadFile = async (file, assetId) => {
    if (!cloudinary?.uploader) {
      throw new Error("Cloudinary is not configured.");
    }

    const base64 = file.buffer.toString("base64");

    const dataUri = `data:${file.mimetype};base64,${base64}`;

    const result = await cloudinary.uploader.upload(dataUri, {
      folder: `universalAssets/${assetId}`,
      resource_type: "auto",
    });

    return {
      provider: "cloudinary",
      url: result.secure_url,
      publicId: result.public_id,
      resourceType: result.resource_type,
      format: result.format || null,
      width: result.width || null,
      height: result.height || null,
    };
  };

  const getCloudinaryFiles = (value, results = []) => {
    if (!value || typeof value !== "object") {
      return results;
    }

    if (Array.isArray(value)) {
      value.forEach((item) => getCloudinaryFiles(item, results));

      return results;
    }

    if (value.provider === "cloudinary" && value.publicId) {
      results.push(value);
    }

    Object.values(value).forEach((child) => {
      if (child && typeof child === "object") {
        getCloudinaryFiles(child, results);
      }
    });

    return results;
  };

  // Only files stored inside THIS asset's Cloudinary folder are
  // ever deleted. Forged publicIds pointing elsewhere are ignored.
  const isFileOfAsset = (file, assetId) =>
    typeof file?.publicId === "string" &&
    typeof assetId === "string" &&
    assetId.length > 0 &&
    file.publicId.startsWith(`universalAssets/${assetId}/`);

  const getAssetCloudinaryFiles = (data, assetId) =>
    getCloudinaryFiles(data).filter((file) => isFileOfAsset(file, assetId));

  const deleteCloudinaryFile = async (file) => {
    if (!file?.publicId || !cloudinary?.uploader) {
      return;
    }

    try {
      await cloudinary.uploader.destroy(file.publicId, {
        resource_type: file.resourceType || "image",
      });
    } catch (error) {
      console.error(
        "Cloudinary deletion failed:",
        file.publicId,
        error.message,
      );
    }
  };

  const deleteCloudinaryFiles = async (data, assetId) => {
    const files = getAssetCloudinaryFiles(data, assetId);

    await Promise.all(files.map(deleteCloudinaryFile));
  };

  const processFiles = async (data, files, assetId) => {
    const result = { ...data };

    if (!files?.length) {
      return result;
    }

    const groupedFiles = {};

    for (const file of files) {
      if (!groupedFiles[file.fieldname]) {
        groupedFiles[file.fieldname] = [];
      }

      groupedFiles[file.fieldname].push(file);
    }

    for (const [fieldName, fieldFiles] of Object.entries(groupedFiles)) {
      const uploadedFiles = await Promise.all(
        fieldFiles.map((file) => uploadFile(file, assetId)),
      );

      result[fieldName] =
        uploadedFiles.length === 1 ? uploadedFiles[0] : uploadedFiles;
    }

    return result;
  };

  // ==========================================================
  // GET ALL ACCESSIBLE ASSETS
  // ==========================================================

  router.get("/data", optionalAuthenticate, async (req, res) => {
    try {
      const requester = getRequester(req);

      // ============================================================
      // HELPERS
      // ============================================================

      const createQueryError = (message) => {
        const error = new Error(message);
        error.statusCode = 400;
        return error;
      };

      const parseQueryObject = (value, defaultValue = {}) => {
        if (value === undefined || value === null || value === "") {
          return defaultValue;
        }

        if (typeof value === "object" && !Array.isArray(value)) {
          return value;
        }

        if (typeof value === "string") {
          try {
            const parsed = JSON.parse(value);

            if (
              parsed &&
              typeof parsed === "object" &&
              !Array.isArray(parsed)
            ) {
              return parsed;
            }
          } catch {
            throw createQueryError("Invalid JSON query parameter.");
          }
        }

        throw createQueryError("Invalid query parameter format.");
      };

      const isSafeFieldPath = (field) => {
        if (typeof field !== "string" || field.length > 150) {
          return false;
        }

        const parts = field.split(".");

        return parts.every(
          (part) =>
            part &&
            !part.startsWith("$") &&
            !["__proto__", "constructor", "prototype"].includes(part),
        );
      };

      const escapeRegex = (value) =>
        value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      const isScalar = (value) =>
        value === null ||
        ["string", "number", "boolean"].includes(typeof value);

      const parsePositiveInteger = (
        value,
        fallback,
        maximum = Number.MAX_SAFE_INTEGER,
      ) => {
        if (value === undefined || value === null || value === "") {
          return fallback;
        }

        const parsed = Number(value);

        if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
          throw createQueryError("Invalid pagination value.");
        }

        return parsed;
      };

      // ============================================================
      // BASE QUERY
      // ============================================================

      const andConditions = [];

      const type =
        typeof req.query.type === "string" ? req.query.type.trim() : null;

      if (type && type !== "all") {
        andConditions.push({ type });
      }

      // Legacy category and status support.
      // Must be plain strings (blocks ?category[$ne]=x style injection).
      if (req.query.category !== undefined) {
        if (typeof req.query.category !== "string") {
          throw createQueryError("Invalid category value.");
        }

        andConditions.push({
          "data.category": req.query.category,
        });
      }

      if (req.query.status !== undefined) {
        if (typeof req.query.status !== "string") {
          throw createQueryError("Invalid status value.");
        }

        andConditions.push({
          "data.status": req.query.status,
        });
      }

      // ============================================================
      // ADVANCED FILTERS
      //
      // Example:
      // filters={
      //   "data.status":"active",
      //   "data.capacity":{"gte":10},
      //   "data.batchId":"batch_123"
      // }
      // ============================================================

      const filters = parseQueryObject(req.query.filters);

      const allowedOperators = [
        "eq",
        "ne",
        "gt",
        "gte",
        "lt",
        "lte",
        "in",
        "nin",
        "contains",
        "startsWith",
        "exists",
      ];

      for (const [field, value] of Object.entries(filters)) {
        if (
          !isSafeFieldPath(field) ||
          !(field.startsWith("data.") || field === "businessType")
        ) {
          throw createQueryError(`Invalid filter field: ${field}`);
        }

        // Exact match.
        if (isScalar(value)) {
          andConditions.push({
            [field]: value,
          });

          continue;
        }

        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw createQueryError(`Invalid filter value for: ${field}`);
        }

        const entries = Object.entries(value);

        if (
          entries.length === 0 ||
          entries.some(([operator]) => !allowedOperators.includes(operator))
        ) {
          throw createQueryError(`Unsupported filter operator for: ${field}`);
        }

        const condition = {};

        for (const [operator, operand] of entries) {
          switch (operator) {
            case "eq":
            case "ne":
            case "gt":
            case "gte":
            case "lt":
            case "lte": {
              if (!isScalar(operand)) {
                throw createQueryError(
                  `Invalid ${operator} value for: ${field}`,
                );
              }

              const mongoOperator = {
                eq: "$eq",
                ne: "$ne",
                gt: "$gt",
                gte: "$gte",
                lt: "$lt",
                lte: "$lte",
              }[operator];

              condition[mongoOperator] = operand;
              break;
            }

            case "in":
            case "nin": {
              if (
                !Array.isArray(operand) ||
                operand.length > 100 ||
                operand.some((item) => !isScalar(item))
              ) {
                throw createQueryError(
                  `Invalid ${operator} filter for: ${field}`,
                );
              }

              condition[operator === "in" ? "$in" : "$nin"] = operand;

              break;
            }

            case "contains":
            case "startsWith": {
              if (
                typeof operand !== "string" ||
                operand.length > 200 ||
                Object.keys(condition).some((key) =>
                  ["$regex", "$options"].includes(key),
                )
              ) {
                throw createQueryError(`Invalid text filter for: ${field}`);
              }

              condition.$regex =
                operator === "startsWith"
                  ? `^${escapeRegex(operand)}`
                  : escapeRegex(operand);

              condition.$options = "i";
              break;
            }

            case "exists": {
              if (typeof operand !== "boolean") {
                throw createQueryError(`Invalid exists filter for: ${field}`);
              }

              condition.$exists = operand;
              break;
            }
          }
        }

        andConditions.push({
          [field]: condition,
        });
      }

      const mongoQuery =
        andConditions.length > 0 ? { $and: andConditions } : {};

      // ============================================================
      // SORTING
      //
      // Examples:
      // sort={"createdAt":-1}
      // sort={"data.title":"asc"}
      // ============================================================

      const requestedSort = parseQueryObject(req.query.sort, {});

      // Empty sort object should still use the default order.
      const sortOptions = {};

      if (Object.keys(requestedSort).length === 0) {
        sortOptions.createdAt = -1;
      } else {
        for (const [field, direction] of Object.entries(requestedSort)) {
          if (
            !isSafeFieldPath(field) ||
            !(
              field === "createdAt" ||
              field === "updatedAt" ||
              field === "type" ||
              field === "businessType" ||
              field.startsWith("data.")
            )
          ) {
            throw createQueryError(`Invalid sort field: ${field}`);
          }

          const normalizedDirection =
            direction === "asc" ? 1 : direction === "desc" ? -1 : direction;

          if (![1, -1].includes(normalizedDirection)) {
            throw createQueryError(`Invalid sort direction for: ${field}`);
          }

          sortOptions[field] = normalizedDirection;
        }
      }

      // ============================================================
      // PAGINATION CONFIGURATION
      // ============================================================

      const paginationConfig = parseQueryObject(req.query.pagination, {});

      const paginationRequested =
        Object.keys(paginationConfig).length > 0 ||
        req.query.page !== undefined ||
        req.query.limit !== undefined;

      let page = 1;
      let limit = 20;

      if (paginationRequested) {
        page = parsePositiveInteger(
          req.query.page ?? paginationConfig.page,
          1,
          1000000000,
        );

        limit = parsePositiveInteger(
          req.query.limit ?? paginationConfig.limit,
          20,
          1000,
        );
      }

      // ============================================================
      // FETCH ASSETS
      //
      // Keep canReadAsset() as the final permission check.
      // ============================================================

      const allAssets = await assetsCollection
        .find(mongoQuery)
        .sort(sortOptions)
        .toArray();

      const accessibleAssets = allAssets.filter((asset) =>
        canReadAsset(asset, requester),
      );

      // ============================================================
      // LEGACY RESPONSE
      //
      // Existing pages receive an array when pagination is not
      // explicitly requested.
      // ============================================================

      if (!paginationRequested) {
        return res.json(accessibleAssets);
      }

      // ============================================================
      // PAGINATED RESPONSE
      // ============================================================

      const totalItems = accessibleAssets.length;
      const totalPages = Math.ceil(totalItems / limit);

      const startIndex = (page - 1) * limit;

      const items = accessibleAssets.slice(startIndex, startIndex + limit);

      return res.json({
        items,
        pagination: {
          page,
          limit,
          totalItems,
          totalPages,
          hasNextPage: page < totalPages,
          hasPreviousPage: page > 1,
        },
      });
    } catch (error) {
      console.error("GET ASSETS ERROR:", error);

      const isQueryError = error.statusCode === 400;

      return res.status(error.statusCode || 500).json({
        message: isQueryError ? error.message : "Failed to retrieve assets.",
        // Internal error details are only exposed for client mistakes.
        ...(isQueryError && { error: error.message }),
      });
    }
  });

  // ==========================================================
  // GET ONE ASSET
  // ==========================================================

  router.get("/data/:id", optionalAuthenticate, async (req, res) => {
    try {
      const requester = getRequester(req);

      const asset = await assetsCollection.findOne(buildIdQuery(req.params.id));

      if (!asset) {
        return res.status(404).json({
          error: "Asset not found.",
        });
      }

      if (!canReadAsset(asset, requester)) {
        return res.status(403).json({
          error: "You do not have access to this asset.",
        });
      }

      return res.json(asset);
    } catch (error) {
      console.error("Get asset failed:", error);

      return res.status(500).json({
        error: "Failed to fetch asset.",
      });
    }
  });

  // ==========================================================
  // CREATE ASSET
  // ==========================================================

  router.post("/data", authenticate, upload.any(), async (req, res) => {
    let processedData = null;
    let assetId = null;

    try {
      const requester = requireRequester(req, res);

      if (!requester) return;

      const payload = parseAssetPayload(req.body.data);

      if (!payload) {
        return res.status(400).json({
          error: "Valid data payload is required.",
        });
      }

      const type = String(payload.type || "").trim();

      if (!type) {
        return res.status(400).json({
          error: "Asset type is required.",
        });
      }

      // Never accept ownership from the frontend.
      const ownerId = requester.uid;
      const ownerEmail = requester.email;

      const businessType = payload.businessType || null;

      let access = normalizeAccess(payload.access);

      // Personal profiles are always private.
      if (type === "user_profile") {
        await ensureProfileIndex();

        access = ownerEmail ? [{ email: ownerEmail, role: "owner" }] : [];
      }

      let assetData = payload.data;

      if (
        !assetData ||
        typeof assetData !== "object" ||
        Array.isArray(assetData)
      ) {
        assetData = {};
      }

      assetId = `asset_${randomUUID()}`;

      processedData = await processFiles(assetData, req.files || [], assetId);

      // The server decides which business profile this record belongs to.
      await resolveBusinessProfileId(type, processedData, requester);

      const now = new Date().toISOString();

      const asset = {
        id: assetId,
        type,
        ownerId,
        ownerEmail,
        businessType,
        access,
        data: processedData,
        createdAt: now,
        updatedAt: now,
      };

      await assetsCollection.insertOne(asset);

      return res.status(201).json(asset);
    } catch (error) {
      if (processedData && assetId) {
        await deleteCloudinaryFiles(processedData, assetId);
      }

      if (error.code === 11000) {
        return res.status(409).json({
          success: false,
          error: "You already have a personal profile.",
          code: "PROFILE_ALREADY_EXISTS",
        });
      }

      console.error("Create asset failed:", error);

      return res.status(500).json({
        error: "Failed to create asset.",
      });
    }
  });

  // ==========================================================
  // UPDATE ASSET
  // ==========================================================

  router.patch("/data/:id", authenticate, upload.any(), async (req, res) => {
    let newlyProcessedData = null;
    let assetId = null;

    try {
      const requester = requireRequester(req, res);

      if (!requester) return;

      const query = buildIdQuery(req.params.id);

      const asset = await assetsCollection.findOne(query);

      if (!asset) {
        return res.status(404).json({
          error: "Asset not found.",
        });
      }

      if (!canWriteAsset(asset, requester)) {
        return res.status(403).json({
          error: "You do not have permission to modify this asset.",
        });
      }

      const payload = parseAssetPayload(req.body.data);

      if (!payload) {
        return res.status(400).json({
          error: "Valid data payload is required.",
        });
      }

      // NOTE: type and ownerId are never taken from the payload on
      // update. Any values the frontend sends for them are ignored,
      // so collaborators and admins are no longer rejected.

      let assetData = payload.data;

      if (
        !assetData ||
        typeof assetData !== "object" ||
        Array.isArray(assetData)
      ) {
        return res.status(400).json({
          error: "A valid data object is required.",
        });
      }

      assetId = asset.id || req.params.id;

      newlyProcessedData = await processFiles(
        assetData,
        req.files || [],
        assetId,
      );

      // `data` is replaced as a whole, so keep server-managed keys
      // that the form does not send.
      if (
        newlyProcessedData.businessProfileId === undefined &&
        asset.data?.businessProfileId !== undefined
      ) {
        newlyProcessedData.businessProfileId = asset.data.businessProfileId;
      }

      // Only the owner / super admin can change sharing.
      // For everyone else the existing access list is kept.
      let access;

      if (asset.type === "user_profile") {
        access = requester.email
          ? [{ email: requester.email, role: "owner" }]
          : [];
      } else if (
        payload.access !== undefined &&
        canManageAccess(asset, requester)
      ) {
        access = normalizeAccess(payload.access);
      } else {
        access = asset.access || [];
      }

      const updatedAssetFields = {
        businessType:
          payload.businessType !== undefined
            ? payload.businessType
            : asset.businessType || null,

        access,

        data: newlyProcessedData,

        updatedAt: new Date().toISOString(),
      };

      await assetsCollection.updateOne(query, {
        $set: updatedAssetFields,
      });

      const updatedAsset = await assetsCollection.findOne(query);

      // Delete old files only after successful DB update,
      // and only files that belong to this asset's folder.
      const oldFiles = getAssetCloudinaryFiles(asset.data, assetId);

      const newFiles = getCloudinaryFiles(newlyProcessedData);

      const newPublicIds = new Set(
        newFiles.map((file) => file.publicId).filter(Boolean),
      );

      const filesToDelete = oldFiles.filter(
        (file) => file.publicId && !newPublicIds.has(file.publicId),
      );

      await Promise.all(filesToDelete.map(deleteCloudinaryFile));

      return res.json(updatedAsset);
    } catch (error) {
      // Clean up newly uploaded files if the update failed.
      if (newlyProcessedData && assetId) {
        try {
          const existingAsset = await assetsCollection.findOne(
            buildIdQuery(req.params.id),
          );

          const existingIds = new Set(
            getCloudinaryFiles(existingAsset?.data).map(
              (file) => file.publicId,
            ),
          );

          const uploadedFiles = getAssetCloudinaryFiles(
            newlyProcessedData,
            assetId,
          );

          await Promise.all(
            uploadedFiles
              .filter(
                (file) => file.publicId && !existingIds.has(file.publicId),
              )
              .map(deleteCloudinaryFile),
          );
        } catch (cleanupError) {
          console.error("Cloudinary cleanup failed:", cleanupError);
        }
      }

      console.error("Update asset failed:", error);

      return res.status(500).json({
        error: "Failed to update asset.",
      });
    }
  });

  // ==========================================================
  // DELETE ASSET
  // ==========================================================

  router.delete("/data/:id", authenticate, async (req, res) => {
    try {
      const requester = requireRequester(req, res);

      if (!requester) return;

      const query = buildIdQuery(req.params.id);

      const asset = await assetsCollection.findOne(query);

      if (!asset) {
        return res.status(404).json({
          error: "Asset not found.",
        });
      }

      if (!canWriteAsset(asset, requester)) {
        return res.status(403).json({
          error: "You do not have permission to delete this asset.",
        });
      }

      await assetsCollection.deleteOne(query);

      await deleteCloudinaryFiles(asset.data, asset.id || req.params.id);

      return res.json({
        success: true,
        id: asset.id || req.params.id,
      });
    } catch (error) {
      console.error("Delete asset failed:", error);

      return res.status(500).json({
        error: "Failed to delete asset.",
      });
    }
  });

  // ==========================================================
  // DEVELOPMENT DATA - SUPER ADMIN ONLY
  // ==========================================================

  router.get("/devdata", authenticate, async (req, res) => {
    try {
      const requester = requireRequester(req, res);

      if (!requester) return;

      if (!requester.isSuperAdmin) {
        return res.status(403).json({
          error: "Super-admin access required.",
        });
      }

      const data = await assetsCollection.find({}).toArray();

      return res.json(data);
    } catch (error) {
      console.error("Get dev data failed:", error);

      return res.status(500).json({
        error: "Failed to fetch dev data.",
      });
    }
  });

  return router;
};

module.exports = createAssetsRouter;