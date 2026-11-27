const express = require("express");
const SSLCommerzPayment = require("sslcommerz-lts");
const { ObjectId } = require("mongodb");

const createPaymentRouter = (
  paymentsCollection,
  assetsCollection,
  authenticate
) => {
  if (typeof authenticate !== "function") {
    throw new Error(
      "Payment router requires Firebase authentication middleware."
    );
  }

  const router = express.Router();

  router.use(express.urlencoded({ extended: true }));

  // ============================================================
  // CONFIGURATION
  // ============================================================

  const store_id = process.env.SSL_STORE_ID?.trim();
  const store_passwd = process.env.SSL_STORE_PASSWORD?.trim();

  const is_live = process.env.SSL_IS_LIVE === "true";

  const FRONTEND_URL = (
    process.env.FRONTEND_URL || "http://localhost:3000"
  ).replace(/\/+$/, "");

  const BACKEND_URL = (
    process.env.BACKEND_URL || "http://localhost:5000"
  ).replace(/\/+$/, "");

  console.log("\n========================================");
  console.log("SSLCommerz Configuration");
  console.log("========================================");
  console.log("Store ID:", store_id || "MISSING");
  console.log("Password configured:", !!store_passwd);
  console.log("Environment:", is_live ? "LIVE" : "SANDBOX");
  console.log("Frontend URL:", FRONTEND_URL);
  console.log("Backend URL:", BACKEND_URL);
  console.log("----------------------------------------");

  // ============================================================
  // HELPERS
  // ============================================================

  const normalizeEmail = (email) => {
    if (typeof email !== "string") return null;
    return email.toLowerCase().trim() || null;
  };

  const getRequester = (req) => ({
    uid: req.user?.uid || null,
    email: normalizeEmail(req.user?.email),
  });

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

  const ownsPayment = (payment, requester) => {
    if (!payment || !requester?.uid) return false;

    if (payment.ownerId) {
      return payment.ownerId === requester.uid;
    }

    // Legacy payment ownership using verified Firebase email.
    return (
      !!requester.email &&
      normalizeEmail(
        payment.customerEmail || payment.customer?.email
      ) === requester.email
    );
  };

  const getPaymentRedirect = (tran_id, status) => {
    return (
      `${FRONTEND_URL}/dashboard/purchases/paymentresult` +
      `?tran_id=${encodeURIComponent(tran_id)}` +
      `&status=${encodeURIComponent(status)}`
    );
  };

  const createGateway = () => {
    if (!store_id || !store_passwd) {
      throw new Error(
        "SSLCommerz credentials are not configured."
      );
    }

    return new SSLCommerzPayment(
      store_id,
      store_passwd,
      is_live
    );
  };

  // ============================================================
  // SAFE VALIDATION RESPONSE
  // Do not store card numbers or the complete gateway response.
  // ============================================================

  const sanitizeValidationResponse = (response) => {
    if (!response) return null;

    return {
      status: response.status || null,
      tran_id: response.tran_id || null,
      val_id: response.val_id || null,
      amount: response.amount || null,
      currency: response.currency || null,
      bank_tran_id: response.bank_tran_id || null,
      tran_date: response.tran_date || null,
      risk_level: response.risk_level ?? null,
      risk_title: response.risk_title || null,
    };
  };

  // ============================================================
  // VALIDATE PAYMENT WITH SSLCOMMERZ
  // ============================================================

  const validatePayment = async (payment, gatewayData) => {
    const val_id = gatewayData?.val_id;

    if (
      typeof val_id !== "string" ||
      !val_id.trim()
    ) {
      return {
        valid: false,
        reason: "Missing SSLCommerz validation ID.",
      };
    }

    const sslcz = createGateway();

    // Official SSLCommerz validation flow.
    const validationResponse = await sslcz.validate({
      val_id: val_id.trim(),
    });

    const validationStatus = validationResponse?.status;

    const statusValid =
      validationStatus === "VALID" ||
      validationStatus === "VALIDATED";

    // Only trust values returned by SSLCommerz validation.
    const validatedAmount = Number(
      validationResponse?.amount
    );

    const storedAmount = Number(payment.amount);

    const amountMatches =
      Number.isFinite(validatedAmount) &&
      Number.isFinite(storedAmount) &&
      Math.abs(validatedAmount - storedAmount) < 0.01;

    const gatewayTranId =
      validationResponse?.tran_id || null;

    const transactionMatches =
      gatewayTranId === payment.tran_id;

    const validatedValId =
      validationResponse?.val_id || null;

    const valIdMatches =
      validatedValId === val_id.trim();

    const gatewayCurrency = (
      validationResponse?.currency || ""
    )
      .toString()
      .trim()
      .toUpperCase();

    const storedCurrency = (
      payment.currency || "BDT"
    )
      .toString()
      .trim()
      .toUpperCase();

    const currencyMatches =
      gatewayCurrency === storedCurrency;

    return {
      valid:
        statusValid &&
        amountMatches &&
        transactionMatches &&
        valIdMatches &&
        currencyMatches,

      validationResponse:
        sanitizeValidationResponse(validationResponse),

      validationStatus,
      amountMatches,
      transactionMatches,
      valIdMatches,
      currencyMatches,
    };
  };

  // ============================================================
  // MARK PAYMENT SUCCESSFUL
  // ============================================================

  const markPaymentSuccessful = async (
    payment,
    validationResponse
  ) => {
    // Never downgrade or overwrite a completed payment.
    if (
      payment.status === "SUCCESS" &&
      payment.purchaseStatus === "PURCHASED"
    ) {
      console.log(
        "Payment already completed:",
        payment.tran_id
      );

      return;
    }

    const now = new Date();

    const result = await paymentsCollection.updateOne(
      {
        tran_id: payment.tran_id,
        status: { $ne: "SUCCESS" },
      },
      {
        $set: {
          status: "SUCCESS",
          purchaseStatus: "PURCHASED",

          val_id:
            validationResponse?.val_id || null,

          customerEmail:
            normalizeEmail(
              payment.customerEmail ||
              payment.customer?.email
            ),

          currency:
            validationResponse?.currency ||
            payment.currency ||
            "BDT",

          validationResponse,

          paidAt: payment.paidAt || now,
          purchasedAt: payment.purchasedAt || now,
          updatedAt: now,
        },
      }
    );

    if (result.modifiedCount > 0) {
      console.log(
        "Purchase recorded:",
        payment.tran_id
      );
    } else {
      console.log(
        "Payment was already updated:",
        payment.tran_id
      );
    }
  };

  // ============================================================
  // PURCHASE HISTORY
  // GET /api/payment/my-purchases
  // ============================================================

  router.get(
    "/my-purchases",
    authenticate,
    async (req, res) => {
      try {
        const requester = requireRequester(req, res);

        if (!requester) return;

        const ownershipConditions = [
          { ownerId: requester.uid },
        ];

        // Support older payment records without ownerId.
        if (requester.email) {
          ownershipConditions.push({
            ownerId: { $exists: false },
            $or: [
              { customerEmail: requester.email },
              { "customer.email": requester.email },
            ],
          });
        }

        const payments = await paymentsCollection
          .find({
            $and: [
              { $or: ownershipConditions },
              {
                status: "SUCCESS",
                purchaseStatus: "PURCHASED",
              },
            ],
          })
          .sort({ purchasedAt: -1 })
          .toArray();

        return res.status(200).json({
          success: true,

          purchases: payments.map((payment) => ({
            tran_id: payment.tran_id,
            amount: payment.amount,
            currency: payment.currency,
            items: payment.items || [],
            customer: payment.customer || null,
            paidAt: payment.paidAt,
            purchasedAt: payment.purchasedAt,
            createdAt: payment.createdAt,
          })),
        });
      } catch (error) {
        console.error("GET PURCHASES ERROR:", error);

        return res.status(500).json({
          success: false,
          error: "Failed to fetch purchases.",
        });
      }
    }
  );

  // ============================================================
  // INITIALIZE PAYMENT
  // POST /api/payment/init
  // ============================================================

  router.post(
    "/init",
    authenticate,
    async (req, res) => {
      try {
        const requester = requireRequester(req, res);

        if (!requester) return;

        const { items, customer } = req.body;

        if (!Array.isArray(items) || items.length === 0) {
          return res.status(400).json({
            success: false,
            error: "Payment items are required.",
          });
        }

        if (!store_id || !store_passwd) {
          return res.status(500).json({
            success: false,
            error: "SSLCommerz credentials are not configured.",
          });
        }

        if (!requester.email) {
          return res.status(400).json({
            success: false,
            error: "Your Firebase account must have an email address.",
          });
        }

        const resolvedItems = [];

        for (const cartItem of items) {
          const { itemId, quantity } = cartItem;

          if (
            typeof itemId !== "string" ||
            !itemId.trim()
          ) {
            return res.status(400).json({
              success: false,
              error: "Each payment item requires a valid itemId.",
            });
          }

          const itemQuantity = Number(quantity || 1);

          if (
            !Number.isInteger(itemQuantity) ||
            itemQuantity <= 0 ||
            itemQuantity > 100
          ) {
            return res.status(400).json({
              success: false,
              error: `Invalid quantity for item: ${itemId}`,
            });
          }

          // Find a purchasable asset.
          let asset = await assetsCollection.findOne({
            id: itemId,
          });

          if (!asset && ObjectId.isValid(itemId)) {
            asset = await assetsCollection.findOne({
              _id: new ObjectId(itemId),
            });
          }

          let matchedCourse = null;

          // If the item is not an asset, search nested courses.
          if (!asset) {
            const parentAsset = await assetsCollection.findOne({
              "data.courses": {
                $elemMatch: {
                  $or: [
                    { courseId: itemId },
                    { _id: itemId },
                    { id: itemId },
                  ],
                },
              },
            });

            if (parentAsset?.data?.courses) {
              matchedCourse = parentAsset.data.courses.find(
                (course) =>
                  course.courseId === itemId ||
                  course._id === itemId ||
                  course.id === itemId
              );
            }
          }

          if (!asset && !matchedCourse) {
            return res.status(404).json({
              success: false,
              error: `Item not found: ${itemId}`,
            });
          }

          let amount = 0;
          let itemName = "Unnamed Item";

          if (matchedCourse) {
            amount = Number(matchedCourse.price || 0);

            itemName =
              matchedCourse.title ||
              matchedCourse.name ||
              "Course Item";
          } else {
            if (
              asset.type !== "package" &&
              asset.type !== "course"
            ) {
              return res.status(400).json({
                success: false,
                error: `Item is not purchasable: ${itemId}`,
              });
            }

            amount = Number(
              asset.data?.amount ||
              asset.data?.price ||
              0
            );

            itemName =
              asset.data?.name ||
              asset.data?.title ||
              "Unnamed Item";
          }

          if (
            !Number.isFinite(amount) ||
            amount <= 0
          ) {
            return res.status(400).json({
              success: false,
              error: `Invalid price for item: ${itemId}`,
            });
          }

          const resolvedItemId = matchedCourse
            ? matchedCourse.courseId ||
              matchedCourse._id ||
              matchedCourse.id
            : asset.id || asset._id?.toString();

          resolvedItems.push({
            itemId: String(resolvedItemId),
            assetId: String(resolvedItemId),

            type: matchedCourse
              ? "course"
              : asset.type || null,

            name: String(itemName).substring(0, 255),

            unitAmount: amount,
            quantity: itemQuantity,

            total:
              Math.round(
                amount * itemQuantity * 100
              ) / 100,
          });
        }

        const totalAmount = Math.round(
          resolvedItems.reduce(
            (total, item) => total + item.total,
            0
          ) * 100
        ) / 100;

        if (totalAmount < 10) {
          return res.status(400).json({
            success: false,
            error: "Minimum SSLCommerz payment amount is BDT 10.",
          });
        }

        if (totalAmount > 500000) {
          return res.status(400).json({
            success: false,
            error: "Maximum SSLCommerz payment amount is BDT 500,000.",
          });
        }

        const tran_id =
          `TXN_${Date.now()}_` +
          Math.random()
            .toString(36)
            .substring(2, 8)
            .toUpperCase();

        const cus_name = String(
          customer?.name || "Customer"
        ).substring(0, 50);

        // Never trust the frontend's customer email.
        const cus_email = requester.email;

        const cus_phone = String(
          customer?.phone || "01700000000"
        ).substring(0, 20);

        const gatewayData = {
          total_amount: totalAmount.toFixed(2),
          currency: "BDT",
          tran_id,

          success_url:
            `${BACKEND_URL}/api/payment/success/${tran_id}`,

          fail_url:
            `${BACKEND_URL}/api/payment/fail/${tran_id}`,

          cancel_url:
            `${BACKEND_URL}/api/payment/cancel/${tran_id}`,

          ipn_url:
            `${BACKEND_URL}/api/payment/ipn`,

          shipping_method: "NO",

          product_name: resolvedItems
            .map((item) => item.name)
            .join(", ")
            .substring(0, 255),

          product_category: "Website Package",
          product_profile: "general",

          cus_name,
          cus_email,
          cus_phone,

          cus_add1: "Dhaka",
          cus_add2: "Dhaka",
          cus_city: "Dhaka",
          cus_state: "Dhaka",
          cus_postcode: "1000",
          cus_country: "Bangladesh",
          cus_fax: "",
        };

        const sslcz = createGateway();

        const apiResponse = await sslcz.init(gatewayData);

        if (
          !apiResponse ||
          apiResponse.status !== "SUCCESS"
        ) {
          return res.status(400).json({
            success: false,
            error:
              apiResponse?.failedreason ||
              "SSLCommerz rejected the payment request.",
            status: apiResponse?.status,
          });
        }

        const gatewayUrl =
          apiResponse.GatewayPageURL ||
          apiResponse.redirectGatewayURL;

        if (!gatewayUrl) {
          return res.status(502).json({
            success: false,
            error: "SSLCommerz did not return a payment gateway URL.",
          });
        }

        const now = new Date();

        const payment = {
          tran_id,

          // Firebase ownership.
          ownerId: requester.uid,
          customerEmail: requester.email,

          amount: totalAmount,
          currency: "BDT",

          items: resolvedItems,

          customer: {
            name: cus_name,
            email: cus_email,
            phone: cus_phone,
          },

          status: "PENDING",
          purchaseStatus: "PENDING",

          sessionkey: apiResponse.sessionkey || null,

          createdAt: now,
          updatedAt: now,
        };

        await paymentsCollection.insertOne(payment);

        console.log(
          "Payment saved as PENDING:",
          tran_id
        );

        return res.status(200).json({
          success: true,
          url: gatewayUrl,
          tran_id,
          amount: totalAmount,
          items: resolvedItems,
        });
      } catch (error) {
        console.error("PAYMENT INIT ERROR:", error);

        return res.status(500).json({
          success: false,
          error:
            error.message ||
            "Internal server error during payment initialization.",
        });
      }
    }
  );

  // ============================================================
  // SUCCESS CALLBACK
  // POST /api/payment/success/:tran_id
  //
  // Public: SSLCommerz must be able to call this endpoint.
  // ============================================================

  router.post(
    "/success/:tran_id",
    async (req, res) => {
      const { tran_id } = req.params;

      try {
        const payment = await paymentsCollection.findOne({
          tran_id,
        });

        if (!payment) {
          return res.redirect(
            getPaymentRedirect(tran_id, "ERROR")
          );
        }

        const result = await validatePayment(
          payment,
          req.body
        );

        if (!result.valid) {
          console.error(
            "Payment validation failed:",
            tran_id,
            result.reason || {
              validationStatus: result.validationStatus,
              amountMatches: result.amountMatches,
              transactionMatches: result.transactionMatches,
              valIdMatches: result.valIdMatches,
              currencyMatches: result.currencyMatches,
            }
          );

          if (
            !(
              payment.status === "SUCCESS" &&
              payment.purchaseStatus === "PURCHASED"
            )
          ) {
            await paymentsCollection.updateOne(
              {
                tran_id,
                status: { $ne: "SUCCESS" },
              },
              {
                $set: {
                  status: "FAILED",
                  purchaseStatus: "NOT_PURCHASED",
                  validationResponse:
                    result.validationResponse || null,
                  updatedAt: new Date(),
                },
              }
            );
          }

          return res.redirect(
            getPaymentRedirect(tran_id, "FAILED")
          );
        }

        await markPaymentSuccessful(
          payment,
          result.validationResponse
        );

        return res.redirect(
          getPaymentRedirect(tran_id, "SUCCESS")
        );
      } catch (error) {
        console.error(
          "SUCCESS CALLBACK ERROR:",
          error
        );

        return res.redirect(
          getPaymentRedirect(tran_id, "ERROR")
        );
      }
    }
  );

  // ============================================================
  // FAIL CALLBACK
  // ============================================================

  router.post(
    "/fail/:tran_id",
    async (req, res) => {
      const { tran_id } = req.params;

      try {
        const payment = await paymentsCollection.findOne({
          tran_id,
        });

        if (
          payment &&
          !(
            payment.status === "SUCCESS" &&
            payment.purchaseStatus === "PURCHASED"
          )
        ) {
          await paymentsCollection.updateOne(
            {
              tran_id,
              status: { $ne: "SUCCESS" },
            },
            {
              $set: {
                status: "FAILED",
                purchaseStatus: "NOT_PURCHASED",
                gatewayStatus: req.body?.status || "FAILED",
                updatedAt: new Date(),
              },
            }
          );
        }

        return res.redirect(
          getPaymentRedirect(tran_id, "FAILED")
        );
      } catch (error) {
        console.error("FAIL CALLBACK ERROR:", error);

        return res.redirect(
          getPaymentRedirect(tran_id, "ERROR")
        );
      }
    }
  );

  // ============================================================
  // CANCEL CALLBACK
  // ============================================================

  router.post(
    "/cancel/:tran_id",
    async (req, res) => {
      const { tran_id } = req.params;

      try {
        const payment = await paymentsCollection.findOne({
          tran_id,
        });

        if (
          payment &&
          !(
            payment.status === "SUCCESS" &&
            payment.purchaseStatus === "PURCHASED"
          )
        ) {
          await paymentsCollection.updateOne(
            {
              tran_id,
              status: { $ne: "SUCCESS" },
            },
            {
              $set: {
                status: "CANCELLED",
                purchaseStatus: "NOT_PURCHASED",
                gatewayStatus: req.body?.status || "CANCELLED",
                updatedAt: new Date(),
              },
            }
          );
        }

        return res.redirect(
          getPaymentRedirect(tran_id, "CANCELLED")
        );
      } catch (error) {
        console.error("CANCEL CALLBACK ERROR:", error);

        return res.redirect(
          getPaymentRedirect(tran_id, "ERROR")
        );
      }
    }
  );

  // ============================================================
  // IPN
  // POST /api/payment/ipn
  //
  // Public: validated through SSLCommerz, not Firebase.
  // ============================================================

  router.post(
    "/ipn",
    async (req, res) => {
      try {
        const { tran_id } = req.body;

        if (!tran_id) {
          return res.status(400).json({
            success: false,
            error: "Transaction ID missing.",
          });
        }

        const payment = await paymentsCollection.findOne({
          tran_id,
        });

        if (!payment) {
          return res.status(404).json({
            success: false,
            error: "Payment record not found.",
          });
        }

        const result = await validatePayment(
          payment,
          req.body
        );

        if (result.valid) {
          await markPaymentSuccessful(
            payment,
            result.validationResponse
          );
        } else {
          console.warn(
            "IPN validation did not pass:",
            tran_id
          );
        }

        return res.status(200).json({
          success: true,
        });
      } catch (error) {
        console.error("IPN ERROR:", error);

        return res.status(500).json({
          success: false,
          error: "IPN processing failed.",
        });
      }
    }
  );

  // ============================================================
  // PAYMENT STATUS
  // GET /api/payment/status/:tran_id
  // ============================================================

  router.get(
    "/status/:tran_id",
    authenticate,
    async (req, res) => {
      try {
        const requester = requireRequester(req, res);

        if (!requester) return;

        const { tran_id } = req.params;

        const payment = await paymentsCollection.findOne({
          tran_id,
        });

        if (!payment) {
          return res.status(404).json({
            success: false,
            error: "Payment not found.",
          });
        }

        if (!ownsPayment(payment, requester)) {
          return res.status(403).json({
            success: false,
            error: "You do not have access to this payment.",
          });
        }

        return res.status(200).json({
          success: true,

          tran_id: payment.tran_id,
          amount: payment.amount,
          currency: payment.currency,
          items: payment.items,
          customer: payment.customer,
          status: payment.status,
          purchaseStatus: payment.purchaseStatus,
          paidAt: payment.paidAt,
          purchasedAt: payment.purchasedAt,
          createdAt: payment.createdAt,
        });
      } catch (error) {
        console.error("PAYMENT STATUS ERROR:", error);

        return res.status(500).json({
          success: false,
          error: "Unable to retrieve payment status.",
        });
      }
    }
  );

  return router;
};

module.exports = createPaymentRouter;