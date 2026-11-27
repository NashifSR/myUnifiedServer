
const express = require("express");
const { createHash } = require("crypto");

// ============================================================
// FOREX NEWS ROUTER
// Mount in index.js:
// app.use("/api/forex-news", createForexNewsRouter(forexNewsCollection));
//
// Requires Node.js 18+ for built-in fetch.
// No additional npm packages required.
// ============================================================

const createForexNewsRouter = (newsCollection) => {
  const router = express.Router();

  // ----------------------------------------------------------
  // CONFIGURATION
  // ----------------------------------------------------------

  const COLLECTION_INTERVAL =
    Number(process.env.FOREX_NEWS_INTERVAL_MS) || 5 * 60 * 1000;

  const GDELT_TIMESPAN = process.env.FOREX_NEWS_TIMESPAN || "24h";
  const GDELT_MAX_RECORDS = 250;

  const MAX_API_LIMIT = 100;
  const DEFAULT_API_LIMIT = 30;

  const GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc";

  // Official central-bank feeds.
  // A failed feed will not stop the other sources.
  const RSS_FEEDS = [
    {
      name: "Federal Reserve",
      url: "https://www.federalreserve.gov/feeds/press_all.xml",
    },
    {
      name: "European Central Bank",
      url: "https://www.ecb.europa.eu/rss/press.html",
    },
  ];

  const CURRENCIES = {
    USD: [
      "united states",
      "u.s.",
      "us economy",
      "u.s. economy",
      "federal reserve",
      "fed ",
      "fomc",
      "jerome powell",
      "treasury",
      "dollar",
      "usd",
    ],
    EUR: [
      "eurozone",
      "euro area",
      "european central bank",
      "ecb",
      "christine lagarde",
      "euro ",
      "eur",
    ],
    GBP: [
      "united kingdom",
      "u.k.",
      "britain",
      "british",
      "bank of england",
      "boe",
      "andrew bailey",
      "sterling",
      "pound",
      "gbp",
    ],
    JPY: [
      "japan",
      "bank of japan",
      "boj",
      "kazuo ueda",
      "yen",
      "jpy",
    ],
    CHF: [
      "switzerland",
      "swiss national bank",
      "snb",
      "swiss franc",
      "chf",
    ],
    CAD: [
      "canada",
      "bank of canada",
      "boc",
      "canadian dollar",
      "cad",
    ],
    AUD: [
      "australia",
      "reserve bank of australia",
      "rba",
      "australian dollar",
      "aud",
    ],
    NZD: [
      "new zealand",
      "reserve bank of new zealand",
      "rbnz",
      "kiwi dollar",
      "nzd",
    ],
  };

  const CATEGORY_RULES = [
    {
      category: "interest_rates",
      keywords: [
        "interest rate",
        "rate decision",
        "rate hike",
        "rate cut",
        "monetary policy",
        "policy rate",
        "federal funds rate",
        "benchmark rate",
      ],
    },
    {
      category: "inflation",
      keywords: [
        "inflation",
        "consumer price index",
        "cpi",
        "producer price index",
        "ppi",
        "core prices",
        "price pressures",
      ],
    },
    {
      category: "employment",
      keywords: [
        "employment",
        "unemployment",
        "nonfarm payroll",
        "non-farm payroll",
        "jobless claims",
        "labor market",
        "labour market",
        "wage growth",
      ],
    },
    {
      category: "gdp_growth",
      keywords: [
        "gross domestic product",
        "gdp",
        "economic growth",
        "recession",
        "contraction",
        "economic output",
      ],
    },
    {
      category: "central_bank",
      keywords: [
        "central bank",
        "federal reserve",
        "ecb",
        "bank of england",
        "bank of japan",
        "monetary authority",
        "central bank governor",
      ],
    },
    {
      category: "geopolitics",
      keywords: [
        "war",
        "military",
        "sanctions",
        "invasion",
        "conflict",
        "ceasefire",
        "geopolitical",
        "trade war",
        "tariff",
      ],
    },
    {
      category: "energy_commodities",
      keywords: [
        "crude oil",
        "oil prices",
        "brent",
        "wti",
        "natural gas",
        "gold prices",
        "commodity prices",
        "opec",
      ],
    },
    {
      category: "trade",
      keywords: [
        "trade balance",
        "trade deficit",
        "trade surplus",
        "exports",
        "imports",
        "customs",
        "trade agreement",
      ],
    },
    {
      category: "politics",
      keywords: [
        "election",
        "president",
        "prime minister",
        "government",
        "parliament",
        "political crisis",
        "budget",
        "fiscal policy",
      ],
    },
  ];

  const HIGH_IMPACT_KEYWORDS = [
    "interest rate decision",
    "rate hike",
    "rate cut",
    "emergency meeting",
    "emergency rate",
    "fomc",
    "nonfarm payroll",
    "non-farm payroll",
    "consumer price index",
    "cpi",
    "inflation report",
    "central bank decision",
    "monetary policy decision",
    "intervention",
    "currency intervention",
    "default",
    "sovereign debt",
    "bank collapse",
    "financial crisis",
    "war",
    "invasion",
    "sanctions",
  ];

  const MEDIUM_IMPACT_KEYWORDS = [
    "interest rate",
    "inflation",
    "unemployment",
    "employment",
    "gdp",
    "economic growth",
    "central bank",
    "trade deficit",
    "trade surplus",
    "recession",
    "oil prices",
    "bond yields",
    "treasury yields",
    "retail sales",
    "pmi",
    "manufacturing",
    "services sector",
    "wage growth",
  ];

  const POSITIVE_KEYWORDS = [
    "growth",
    "increase",
    "rise",
    "strong",
    "surge",
    "higher",
    "beat expectations",
    "above forecast",
    "hawkish",
    "rate hike",
    "tightening",
    "recovery",
    "expansion",
  ];

  const NEGATIVE_KEYWORDS = [
    "decline",
    "decrease",
    "fall",
    "drop",
    "weak",
    "lower",
    "miss expectations",
    "below forecast",
    "dovish",
    "rate cut",
    "easing",
    "recession",
    "contraction",
    "crisis",
  ];

  // ----------------------------------------------------------
  // HELPERS
  // ----------------------------------------------------------

  const cleanText = (value) => {
    if (typeof value !== "string") return "";

    return value
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&#(\d+);/g, (_, code) =>
        String.fromCodePoint(Number(code)),
      )
      .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
        String.fromCodePoint(parseInt(code, 16)),
      )
      .replace(/\s+/g, " ")
      .trim();
  };

  const escapeRegex = (value) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const containsKeyword = (text, keyword) => {
    const escaped = escapeRegex(keyword.trim());
    const pattern = new RegExp(
      `(^|[^a-z0-9])${escaped}($|[^a-z0-9])`,
      "i",
    );

    return pattern.test(text);
  };

  const countKeywordMatches = (text, keywords) => {
    return keywords.filter((keyword) =>
      containsKeyword(text, keyword),
    ).length;
  };

  const normalizeUrl = (value) => {
    try {
      const url = new URL(value);

      if (!["http:", "https:"].includes(url.protocol)) return null;

      url.hash = "";

      [
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_term",
        "utm_content",
        "fbclid",
        "gclid",
      ].forEach((key) => url.searchParams.delete(key));

      return url.toString();
    } catch {
      return null;
    }
  };

  const createNewsId = (url) => {
    return createHash("sha256").update(url).digest("hex");
  };

  const parseDate = (value) => {
    if (!value) return new Date();

    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? new Date() : date;
  };

  const getCurrencyMatches = (text) => {
    const currencies = [];

    for (const [currency, keywords] of Object.entries(CURRENCIES)) {
      if (
        keywords.some((keyword) => containsKeyword(text, keyword))
      ) {
        currencies.push(currency);
      }
    }

    return currencies;
  };

  const getCategories = (text) => {
    return CATEGORY_RULES.filter((rule) =>
      rule.keywords.some((keyword) =>
        containsKeyword(text, keyword),
      ),
    ).map((rule) => rule.category);
  };

  const getImpact = (text) => {
    const highMatches = countKeywordMatches(
      text,
      HIGH_IMPACT_KEYWORDS,
    );

    const mediumMatches = countKeywordMatches(
      text,
      MEDIUM_IMPACT_KEYWORDS,
    );

    let score = 10;

    score += highMatches * 25;
    score += mediumMatches * 10;

    score = Math.min(score, 100);

    let level = "low";

    if (score >= 60) level = "high";
    else if (score >= 30) level = "medium";

    return {
      level,
      score,
    };
  };

  const getSentiment = (text) => {
    const positive = countKeywordMatches(
      text,
      POSITIVE_KEYWORDS,
    );

    const negative = countKeywordMatches(
      text,
      NEGATIVE_KEYWORDS,
    );

    if (positive > negative) return "positive";
    if (negative > positive) return "negative";

    return "neutral";
  };

  const classifyArticle = (title, description) => {
    const combinedText = `${title} ${description}`.toLowerCase();

    const currencies = getCurrencyMatches(combinedText);
    const categories = getCategories(combinedText);
    const impact = getImpact(combinedText);
    const sentiment = getSentiment(combinedText);

    return {
      currencies,
      categories,
      impactLevel: impact.level,
      impactScore: impact.score,
      sentiment,
      isForexRelevant:
        currencies.length > 0 ||
        categories.length > 0,
    };
  };

  const normalizeArticle = (article) => {
    const title = cleanText(article.title);
    const description = cleanText(
      article.description || article.summary || "",
    );

    const url = normalizeUrl(article.url);

    if (!title || !url) return null;

    const classification = classifyArticle(
      title,
      description,
    );

    return {
      id: createNewsId(url),
      title,
      description,
      url,
      source: article.source || "Unknown",
      sourceType: article.sourceType || "unknown",
      domain: article.domain || null,
      language: article.language || null,
      country: article.country || null,

      publishedAt: parseDate(article.publishedAt),
      collectedAt: new Date(),

      currencies: classification.currencies,
      categories: classification.categories,
      impactLevel: classification.impactLevel,
      impactScore: classification.impactScore,
      sentiment: classification.sentiment,
      isForexRelevant: classification.isForexRelevant,

      classificationVersion: 1,
    };
  };

  // ----------------------------------------------------------
  // GDELT COLLECTOR
  // ----------------------------------------------------------

  const GDELT_QUERY =
    '("forex" OR "foreign exchange" OR currency OR "exchange rate" OR "central bank" OR "Federal Reserve" OR "European Central Bank" OR "Bank of England" OR "Bank of Japan" OR inflation OR "interest rate" OR "nonfarm payroll" OR unemployment OR GDP OR "trade balance" OR "monetary policy" OR "bond yields")';

  const fetchGDELT = async () => {
    const params = new URLSearchParams({
      query: GDELT_QUERY,
      mode: "ArtList",
      format: "json",
      maxrecords: String(GDELT_MAX_RECORDS),
      timespan: GDELT_TIMESPAN,
      sort: "DateDesc",
    });

    const response = await fetch(`${GDELT_URL}?${params}`, {
      headers: {
        "User-Agent": "ForexNewsCollector/1.0",
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`GDELT returned HTTP ${response.status}`);
    }

    const contentType = response.headers.get("content-type") || "";

    if (!contentType.includes("json")) {
      throw new Error("GDELT returned a non-JSON response.");
    }

    const data = await response.json();

    if (!Array.isArray(data.articles)) {
      return [];
    }

    return data.articles.map((item) => ({
      title: item.title,
      url: item.url,
      description: "",
      source: item.domain || "GDELT",
      sourceType: "gdelt",
      domain: item.domain || null,
      language: item.language || null,
      country: item.sourcecountry || null,
      publishedAt: item.seendate,
    }));
  };

  // ----------------------------------------------------------
  // RSS / ATOM PARSER
  // No external XML parser required.
  // ----------------------------------------------------------

  const getXmlTag = (xml, tagName) => {
    const escaped = escapeRegex(tagName);

    const regex = new RegExp(
      `<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}\\s*>`,
      "i",
    );

    const match = xml.match(regex);

    if (!match) return "";

    return match[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .trim();
  };

  const getXmlLink = (xml) => {
    const linkTag = xml.match(/<link\b([^>]*)\/?>/i);

    if (linkTag) {
      const href = linkTag[1].match(/href=["']([^"']+)["']/i);
      if (href) return cleanText(href[1]);
    }

    return cleanText(getXmlTag(xml, "link"));
  };

  const fetchRSSFeed = async (feed) => {
    const response = await fetch(feed.url, {
      headers: {
        "User-Agent": "ForexNewsCollector/1.0",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
      },
    });

    if (!response.ok) {
      throw new Error(`${feed.name} returned HTTP ${response.status}`);
    }

    const xml = await response.text();

    const blocks = xml.match(
      /<(?:item|entry)\b[^>]*>[\s\S]*?<\/(?:item|entry)\s*>/gi,
    ) || [];

    return blocks.map((block) => {
      const title = getXmlTag(block, "title");

      const description =
        getXmlTag(block, "description") ||
        getXmlTag(block, "summary") ||
        getXmlTag(block, "content");

      const url = getXmlLink(block);

      const publishedAt =
        getXmlTag(block, "pubDate") ||
        getXmlTag(block, "published") ||
        getXmlTag(block, "updated");

      return {
        title,
        description,
        url,
        source: feed.name,
        sourceType: "official_rss",
        domain: new URL(feed.url).hostname,
        publishedAt,
      };
    });
  };

  // ----------------------------------------------------------
  // SAVE ARTICLES
  // ----------------------------------------------------------

  const saveArticles = async (rawArticles) => {
    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    for (const rawArticle of rawArticles) {
      const article = normalizeArticle(rawArticle);

      if (!article) {
        skipped++;
        continue;
      }

      try {
        const result = await newsCollection.updateOne(
          { id: article.id },
          {
            $setOnInsert: article,
          },
          { upsert: true },
        );

        if (result.upsertedCount > 0) {
          inserted++;
        } else {
          skipped++;
        }
      } catch (error) {
        // A duplicate-key race should not stop the collector.
        if (error.code === 11000) {
          skipped++;
          continue;
        }

        console.error(
          "Forex news save failed:",
          article.title,
          error.message,
        );
      }
    }

    return {
      received: rawArticles.length,
      inserted,
      updated,
      skipped,
    };
  };

  // ----------------------------------------------------------
  // COLLECTION ENGINE
  // ----------------------------------------------------------

  let isCollecting = false;

  const collectorStatus = {
    running: false,
    lastStartedAt: null,
    lastCompletedAt: null,
    lastSuccessAt: null,
    lastError: null,
    lastResult: null,
    nextRunAt: null,
  };

  const collectNews = async () => {
    if (isCollecting) {
      return {
        success: false,
        message: "Collection is already running.",
      };
    }

    isCollecting = true;

    collectorStatus.running = true;
    collectorStatus.lastStartedAt = new Date();
    collectorStatus.lastError = null;

    const sourceResults = {};
    const allArticles = [];

    try {
      // GDELT
      try {
        const articles = await fetchGDELT();
        allArticles.push(...articles);

        sourceResults.gdelt = {
          success: true,
          received: articles.length,
        };
      } catch (error) {
        sourceResults.gdelt = {
          success: false,
          error: error.message,
        };

        console.error("GDELT collection failed:", error.message);
      }

      // Official RSS feeds
      for (const feed of RSS_FEEDS) {
        try {
          const articles = await fetchRSSFeed(feed);
          allArticles.push(...articles);

          sourceResults[feed.name] = {
            success: true,
            received: articles.length,
          };
        } catch (error) {
          sourceResults[feed.name] = {
            success: false,
            error: error.message,
          };

          console.error(
            `${feed.name} collection failed:`,
            error.message,
          );
        }
      }

      const saveResult = await saveArticles(allArticles);

      const anySourceSucceeded = Object.values(sourceResults).some(
        (result) => result.success,
      );

      const result = {
        success: anySourceSucceeded,
        sources: sourceResults,
        ...saveResult,
      };

      collectorStatus.lastResult = result;
      collectorStatus.lastCompletedAt = new Date();

      if (anySourceSucceeded) {
        collectorStatus.lastSuccessAt = new Date();
      }

      if (!anySourceSucceeded) {
        collectorStatus.lastError = "All news sources failed.";
      }

      console.log(
        "[Forex News] Collection finished:",
        JSON.stringify(result),
      );

      return result;
    } catch (error) {
      collectorStatus.lastError = error.message;

      console.error("[Forex News] Collection failed:", error);

      return {
        success: false,
        error: error.message,
      };
    } finally {
      isCollecting = false;
      collectorStatus.running = false;
    }
  };

  // ----------------------------------------------------------
  // AUTOMATIC SCHEDULER
  // ----------------------------------------------------------

  let schedulerStarted = false;
  let schedulerTimer = null;

  const scheduleNextCollection = () => {
    collectorStatus.nextRunAt = new Date(
      Date.now() + COLLECTION_INTERVAL,
    );

    schedulerTimer = setTimeout(async () => {
      await collectNews();
      scheduleNextCollection();
    }, COLLECTION_INTERVAL);

    // Do not keep Node alive solely for this timer.
    if (schedulerTimer.unref) {
      schedulerTimer.unref();
    }
  };

  const startCollector = async () => {
    if (schedulerStarted) return;

    schedulerStarted = true;

    try {
      await newsCollection.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { publishedAt: -1 } },
        { key: { currencies: 1, publishedAt: -1 } },
        { key: { categories: 1, publishedAt: -1 } },
        { key: { impactLevel: 1, publishedAt: -1 } },
        { key: { source: 1, publishedAt: -1 } },
      ]);

      console.log("[Forex News] MongoDB indexes ready.");
    } catch (error) {
      console.error(
        "[Forex News] Index creation failed:",
        error.message,
      );
    }

    console.log(
      `[Forex News] Collector started. Interval: ${
        COLLECTION_INTERVAL / 1000
      } seconds.`,
    );

    // Initial collection.
    await collectNews();

    scheduleNextCollection();
  };

  // Start in the background after the router is mounted.
  // This prevents the initial API setup from blocking server startup.
  setImmediate(() => {
    startCollector().catch((error) => {
      console.error("[Forex News] Startup failed:", error);
    });
  });

  // ----------------------------------------------------------
  // API: COLLECTOR STATUS
  // GET /api/forex-news/status
  // ----------------------------------------------------------

  router.get("/status", (req, res) => {
    res.json({
      success: true,
      collector: {
        ...collectorStatus,
        intervalMs: COLLECTION_INTERVAL,
        timespan: GDELT_TIMESPAN,
        sources: [
          "GDELT",
          ...RSS_FEEDS.map((feed) => feed.name),
        ],
      },
    });
  });

  // ----------------------------------------------------------
  // API: GET NEWS
  // GET /api/forex-news/news
  //
  // Optional query parameters:
  // ?currency=USD
  // ?category=inflation
  // ?impact=high
  // ?sentiment=positive
  // ?source=GDELT
  // ?search=dollar
  // ?from=2026-11-01
  // ?to=2026-11-14
  // ?page=1
  // ?limit=30
  // ----------------------------------------------------------

  router.get("/news", async (req, res) => {
    try {
      const page = Math.max(
        1,
        parseInt(req.query.page, 10) || 1,
      );

      const limit = Math.min(
        MAX_API_LIMIT,
        Math.max(
          1,
          parseInt(req.query.limit, 10) || DEFAULT_API_LIMIT,
        ),
      );

      const query = {};

      if (req.query.currency) {
        const currency = String(req.query.currency).toUpperCase();

        if (!Object.prototype.hasOwnProperty.call(CURRENCIES, currency)) {
          return res.status(400).json({
            error: "Invalid currency filter.",
          });
        }

        query.currencies = currency;
      }

      if (req.query.category) {
        query.categories = String(req.query.category).toLowerCase();
      }

      if (req.query.impact) {
        const impact = String(req.query.impact).toLowerCase();

        if (!["low", "medium", "high"].includes(impact)) {
          return res.status(400).json({
            error: "Impact must be low, medium, or high.",
          });
        }

        query.impactLevel = impact;
      }

      if (req.query.sentiment) {
        const sentiment = String(req.query.sentiment).toLowerCase();

        if (!["positive", "negative", "neutral"].includes(sentiment)) {
          return res.status(400).json({
            error: "Invalid sentiment filter.",
          });
        }

        query.sentiment = sentiment;
      }

      if (req.query.source) {
        query.source = {
          $regex: String(req.query.source),
          $options: "i",
        };
      }

      if (req.query.from || req.query.to) {
        query.publishedAt = {};

        if (req.query.from) {
          const from = new Date(req.query.from);

          if (Number.isNaN(from.getTime())) {
            return res.status(400).json({
              error: "Invalid from date.",
            });
          }

          query.publishedAt.$gte = from;
        }

        if (req.query.to) {
          const to = new Date(req.query.to);

          if (Number.isNaN(to.getTime())) {
            return res.status(400).json({
              error: "Invalid to date.",
            });
          }

          // Include the entire selected date when YYYY-MM-DD is supplied.
          if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to))) {
            to.setHours(23, 59, 59, 999);
          }

          query.publishedAt.$lte = to;
        }
      }

      if (req.query.search) {
        const search = String(req.query.search).trim().slice(0, 100);

        if (search) {
          query.$or = [
            { title: { $regex: search, $options: "i" } },
            { description: { $regex: search, $options: "i" } },
            { domain: { $regex: search, $options: "i" } },
          ];
        }
      }

      const total = await newsCollection.countDocuments(query);

      const articles = await newsCollection
        .find(query)
        .sort({ publishedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray();

      res.json({
        success: true,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
          hasNextPage: page * limit < total,
          hasPreviousPage: page > 1,
        },
        data: articles,
      });
    } catch (error) {
      console.error("Get forex news failed:", error);

      res.status(500).json({
        error: "Failed to fetch forex news.",
      });
    }
  });

  // ----------------------------------------------------------
  // API: GET SINGLE ARTICLE
  // GET /api/forex-news/news/:id
  // ----------------------------------------------------------

  router.get("/news/:id", async (req, res) => {
    try {
      const article = await newsCollection.findOne({
        id: req.params.id,
      });

      if (!article) {
        return res.status(404).json({
          error: "News article not found.",
        });
      }

      res.json({
        success: true,
        data: article,
      });
    } catch (error) {
      console.error("Get forex news article failed:", error);

      res.status(500).json({
        error: "Failed to fetch news article.",
      });
    }
  });

  // ----------------------------------------------------------
  // API: DASHBOARD STATISTICS
  // GET /api/forex-news/stats
  // ----------------------------------------------------------

  router.get("/stats", async (req, res) => {
    try {
      const [
        total,
        highImpact,
        mediumImpact,
        lowImpact,
        currencyStats,
        categoryStats,
        sourceStats,
        latestArticle,
      ] = await Promise.all([
        newsCollection.countDocuments({}),
        newsCollection.countDocuments({ impactLevel: "high" }),
        newsCollection.countDocuments({ impactLevel: "medium" }),
        newsCollection.countDocuments({ impactLevel: "low" }),

        newsCollection.aggregate([
          { $unwind: "$currencies" },
          {
            $group: {
              _id: "$currencies",
              count: { $sum: 1 },
            },
          },
          { $sort: { count: -1 } },
        ]).toArray(),

        newsCollection.aggregate([
          { $unwind: "$categories" },
          {
            $group: {
              _id: "$categories",
              count: { $sum: 1 },
            },
          },
          { $sort: { count: -1 } },
        ]).toArray(),

        newsCollection.aggregate([
          {
            $group: {
              _id: "$source",
              count: { $sum: 1 },
            },
          },
          { $sort: { count: -1 } },
          { $limit: 10 },
        ]).toArray(),

        newsCollection.findOne(
          {},
          { sort: { publishedAt: -1 } },
        ),
      ]);

      res.json({
        success: true,
        data: {
          total,
          impact: {
            high: highImpact,
            medium: mediumImpact,
            low: lowImpact,
          },
          currencies: currencyStats.map((item) => ({
            currency: item._id,
            count: item.count,
          })),
          categories: categoryStats.map((item) => ({
            category: item._id,
            count: item.count,
          })),
          sources: sourceStats.map((item) => ({
            source: item._id,
            count: item.count,
          })),
          latestArticle,
          collector: {
            running: collectorStatus.running,
            lastSuccessAt: collectorStatus.lastSuccessAt,
            nextRunAt: collectorStatus.nextRunAt,
          },
        },
      });
    } catch (error) {
      console.error("Get forex news stats failed:", error);

      res.status(500).json({
        error: "Failed to fetch forex news statistics.",
      });
    }
  });

  // ----------------------------------------------------------
  // API: GET AVAILABLE FILTERS
  // GET /api/forex-news/filters
  // ----------------------------------------------------------

  router.get("/filters", (req, res) => {
    res.json({
      success: true,
      data: {
        currencies: Object.keys(CURRENCIES),
        categories: CATEGORY_RULES.map((item) => item.category),
        impactLevels: ["low", "medium", "high"],
        sentiments: ["positive", "negative", "neutral"],
        sources: [
          "GDELT",
          ...RSS_FEEDS.map((feed) => feed.name),
        ],
      },
    });
  });

  return router;
};

module.exports = createForexNewsRouter;
