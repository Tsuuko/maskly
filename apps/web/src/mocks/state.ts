import type { Alias, FailedInboxItem, ReceiveLog, Settings } from "@maskly/shared";

const emailDomain = "alias.maskly.test";
const mainDestination = { id: "dst_main", email: "main@example.com", status: "verified" as const };
const archiveDestination = {
  id: "dst_archive",
  email: "archive@example.com",
  status: "verified" as const,
};
const destinations = [
  mainDestination,
  archiveDestination,
  { id: "dst_pending", email: "pending@example.com", status: "pending" as const },
];

function alias(
  id: string,
  localPart: string,
  status: Alias["status"],
  options: Partial<Alias> = {},
): Alias {
  const createdAt = options.createdAt ?? "2026-07-20T08:30:00.000Z";
  const domain = options.domain ?? emailDomain;
  return {
    id,
    localPart,
    domain,
    fullAddress: `${localPart}@${domain}`,
    label: options.label ?? null,
    siteUrl: options.siteUrl ?? null,
    siteKey: options.siteKey ?? null,
    note: options.note ?? null,
    blockedSubjectPatterns: options.blockedSubjectPatterns ?? [],
    status,
    generationMode: options.generationMode ?? "site_random",
    randomLength: options.randomLength === undefined ? 6 : options.randomLength,
    destinationIds: options.destinationIds ?? ["dst_main"],
    destinations: options.destinations ?? [mainDestination],
    createdAt,
    updatedAt: options.updatedAt ?? createdAt,
    deletedAt: status === "deleted" ? "2026-07-27T10:00:00.000Z" : null,
    lastReceivedAt:
      options.lastReceivedAt === undefined ? "2026-07-27T15:42:00.000Z" : options.lastReceivedAt,
    receiveCount: options.receiveCount ?? 12,
  };
}

const BULK_SITES = [
  { prefix: "shop", label: "Shopping", domain: "shop.example.org" },
  { prefix: "news", label: "Tech news", domain: "news.example.com" },
  { prefix: "travel", label: "Travel", domain: "travel.example.net" },
  { prefix: "gaming", label: "Gaming", domain: "gaming.example.io" },
  { prefix: "finance", label: "Finance", domain: "finance.example.dev" },
  { prefix: "social", label: "Social", domain: "social.example.app" },
] as const;

const initialAliases: Alias[] = [
  alias("als_amazon", "amazon-k8x4p9", "active", {
    label: "Amazon",
    siteUrl: "https://amazon.co.jp",
    siteKey: "amazon.co.jp",
    receiveCount: 48,
    destinationIds: ["dst_main", "dst_archive"],
    destinations: [mainDestination, archiveDestination],
    blockedSubjectPatterns: ["newsletter", "unsubscribe"],
  }),
  alias("als_github", "github-p7m2qx", "active", {
    label: "GitHub",
    siteUrl: "https://github.com",
    siteKey: "github.com",
    receiveCount: 21,
  }),
  alias("als_bank", "banking-r4n8zc", "active", {
    label: "Banking",
    siteKey: "example-bank.jp",
    note: "Statements and security alerts",
    receiveCount: 7,
    blockedSubjectPatterns: ["campaign", "promotion"],
  }),
  alias("als_old", "old-shop-v3t6aa", "disabled", {
    label: "Old shop",
    siteKey: "old-shop.example",
    lastReceivedAt: "2026-06-03T01:20:00.000Z",
  }),
  alias("als_news1", "news-a3f7kq", "active", {
    label: "Tech news",
    siteUrl: "https://news.example.com",
    siteKey: "news.example.com",
    receiveCount: 33,
  }),
  alias("als_news2", "news-b8m2vd", "active", {
    label: "Science digest",
    siteUrl: "https://news.example.com",
    siteKey: "news.example.com",
    receiveCount: 9,
  }),
  alias("als_shop", "shopping-q5w9et", "active", {
    label: "Shopping",
    siteUrl: "https://shop.example.org",
    siteKey: "shop.example.org",
    receiveCount: 5,
  }),
  alias("als_travel", "travel-h6j3xr", "active", {
    label: "Travel bookings",
    siteUrl: "https://travel.example.net",
    siteKey: "travel.example.net",
    receiveCount: 17,
  }),
  alias("als_gaming", "gaming-z2c8ub", "active", {
    label: "Gaming",
    siteUrl: "https://gaming.example.io",
    siteKey: "gaming.example.io",
    receiveCount: 26,
  }),
  alias("als_deleted", "newsletter-archive", "deleted", {
    label: "Archived newsletter",
    generationMode: "manual",
    randomLength: null,
    lastReceivedAt: null,
    receiveCount: 0,
  }),
  // Bulk fixtures so paging and selection behaviour can be exercised in the
  // dev mock. Sites cycle through a fixed pool so site filters stay useful.
  ...Array.from({ length: 140 }, (_, index) => {
    const site = BULK_SITES[index % BULK_SITES.length]!;
    const day = String((index % 27) + 1).padStart(2, "0");
    return alias(
      `als_bulk_${String(index + 1).padStart(3, "0")}`,
      `${site.prefix}-${String(index + 1).padStart(3, "0")}`,
      index % 23 === 0 ? "disabled" : "active",
      {
        label: `${site.label} #${index + 1}`,
        siteUrl: `https://${site.domain}`,
        siteKey: site.domain,
        receiveCount: index % 30,
        createdAt: `2026-07-${day}T09:00:00.000Z`,
        updatedAt: `2026-07-${day}T09:00:00.000Z`,
      },
    );
  }),
];

const initialLogs: ReceiveLog[] = [
  {
    id: "log_001",
    receivedAt: "2026-07-28T01:20:00.000Z",
    aliasId: "als_amazon",
    rcptTo: `amazon-k8x4p9@${emailDomain}`,
    aliasStatus: "registered",
    currentAliasStatus: null,
    routeType: "alias",
    result: "forwarded",
    mailFrom: "bounce@amazon.co.jp",
    headerFrom: "Amazon <shipment@amazon.co.jp>",
    subject: "Your order has shipped",
    messageId: "<mock-001@amazon.co.jp>",
    rawSize: 48231,
    deliveryResults: [
      {
        destinationId: "dst_main",
        email: "main@example.com",
        result: "forwarded",
        errorCode: null,
        errorMessage: null,
      },
    ],
    errorReason: null,
  },
  {
    id: "log_002",
    receivedAt: "2026-07-27T22:10:00.000Z",
    aliasId: "als_github",
    rcptTo: `github-p7m2qx@${emailDomain}`,
    aliasStatus: "registered",
    currentAliasStatus: null,
    routeType: "alias",
    result: "partial_failed",
    mailFrom: "notifications@github.com",
    headerFrom: "GitHub <notifications@github.com>",
    subject: "Security alert for your repository",
    messageId: "<mock-002@github.com>",
    rawSize: 29118,
    deliveryResults: [
      {
        destinationId: "dst_main",
        email: "main@example.com",
        result: "forwarded",
        errorCode: null,
        errorMessage: null,
      },
      {
        destinationId: "dst_archive",
        email: "archive@example.com",
        result: "failed",
        errorCode: "FORWARD_FAILED",
        errorMessage: "Mailbox temporarily unavailable",
      },
    ],
    errorReason: "FORWARD_FAILED",
  },
  {
    id: "log_003",
    receivedAt: "2026-07-27T18:45:00.000Z",
    aliasId: null,
    rcptTo: `conference-2026@${emailDomain}`,
    aliasStatus: "unregistered",
    currentAliasStatus: null,
    routeType: "catch_all",
    result: "catch_all_forwarded",
    mailFrom: "events@example.org",
    headerFrom: "Example Conference",
    subject: "Confirm your registration",
    messageId: "<mock-003@example.org>",
    rawSize: 15502,
    deliveryResults: [
      {
        destinationId: "dst_main",
        email: "main@example.com",
        result: "forwarded",
        errorCode: null,
        errorMessage: null,
      },
    ],
    errorReason: null,
  },
  // 250 logs total gives the infinite-scroll view three 100-item pages in the dev mock.
  ...Array.from({ length: 247 }, (_, index): ReceiveLog => {
    const number = index + 1;
    const site = BULK_SITES[index % BULK_SITES.length]!;
    const day = String((index % 27) + 1).padStart(2, "0");
    const hour = String(index % 24).padStart(2, "0");
    const unregistered = index % 6 === 0;
    const partialFailure = !unregistered && index % 13 === 0;
    const result = unregistered
      ? "catch_all_forwarded"
      : partialFailure
        ? "partial_failed"
        : "forwarded";
    const routeType = unregistered ? "catch_all" : "alias";
    const aliasNumber = number <= 140 ? number : null;
    const localPart = `${site.prefix}-${String(number).padStart(3, "0")}`;
    const destination = index % 2 === 0 ? archiveDestination : mainDestination;
    const deliveryResults = partialFailure
      ? [
          {
            destinationId: mainDestination.id,
            email: mainDestination.email,
            result: "forwarded" as const,
            errorCode: null,
            errorMessage: null,
          },
          {
            destinationId: archiveDestination.id,
            email: archiveDestination.email,
            result: "failed" as const,
            errorCode: "FORWARD_FAILED",
            errorMessage: "Mailbox temporarily unavailable",
          },
        ]
      : [
          {
            destinationId: destination.id,
            email: destination.email,
            result: "forwarded" as const,
            errorCode: null,
            errorMessage: null,
          },
        ];
    return {
      id: `log_bulk_${String(number).padStart(3, "0")}`,
      receivedAt: `2026-07-${day}T${hour}:30:00.000Z`,
      aliasId:
        unregistered || aliasNumber === null
          ? null
          : `als_bulk_${String(aliasNumber).padStart(3, "0")}`,
      rcptTo: `${localPart}@${emailDomain}`,
      aliasStatus: unregistered ? "unregistered" : "registered",
      currentAliasStatus: null,
      routeType,
      result,
      mailFrom: `notifications@${site.domain}`,
      headerFrom: `${site.label} Notifications`,
      subject: `${site.label} delivery #${number}`,
      messageId: `<mock-bulk-${number}@${site.domain}>`,
      rawSize: 18000 + number * 211,
      deliveryResults,
      errorReason: partialFailure ? "FORWARD_FAILED" : null,
    };
  }),
];

const initialFailedItems: FailedInboxItem[] = [
  {
    id: "fin_github",
    receiveLogId: "log_002",
    aliasId: "als_github",
    receivedAt: "2026-07-27T22:10:00.000Z",
    rcptTo: `github-p7m2qx@${emailDomain}`,
    aliasStatus: "registered",
    routeType: "alias",
    mailFrom: "notifications@github.com",
    headerFrom: "GitHub <notifications@github.com>",
    subject: "Security alert for your repository",
    messageId: "<mock-002@github.com>",
    rawSize: 29118,
    failedDestinations: [
      {
        destinationId: "dst_archive",
        email: "archive@example.com",
        errorCode: "FORWARD_FAILED",
        errorMessage: "Mailbox temporarily unavailable",
      },
    ],
    errorSummary: "One of two destinations failed",
    r2Key: "failed-mails/2026/07/27/fin_github.eml",
    status: "unread",
    createdAt: "2026-07-27T22:10:01.000Z",
    updatedAt: "2026-07-27T22:10:01.000Z",
  },
  {
    id: "fin_provider",
    receiveLogId: null,
    aliasId: "als_bank",
    receivedAt: "2026-07-26T06:15:00.000Z",
    rcptTo: `banking-r4n8zc@${emailDomain}`,
    aliasStatus: "registered",
    routeType: "alias",
    mailFrom: "alerts@example-bank.jp",
    headerFrom: "Example Bank",
    subject: "Monthly statement ready",
    messageId: "<mock-bank@example-bank.jp>",
    rawSize: 86211,
    failedDestinations: [
      {
        destinationId: "dst_main",
        email: "main@example.com",
        errorCode: "FORWARD_FAILED",
        errorMessage: "Policy rejected",
      },
    ],
    errorSummary: "All destinations failed",
    r2Key: "failed-mails/2026/07/26/fin_provider.eml",
    status: "read",
    createdAt: "2026-07-26T06:15:01.000Z",
    updatedAt: "2026-07-26T09:00:00.000Z",
  },
  // Bulk fixtures keep pagination, filtering, and multi-selection useful in the dev mock.
  ...Array.from({ length: 148 }, (_, index): FailedInboxItem => {
    const number = index + 1;
    const site = BULK_SITES[index % BULK_SITES.length]!;
    const day = String((index % 27) + 1).padStart(2, "0");
    const stamp = `2026-07-${day}T${String(index % 24).padStart(2, "0")}:30:00.000Z`;
    const status = index % 5 === 0 ? "archived" : index % 2 === 0 ? "unread" : "read";
    const destinationId = index % 2 === 0 ? "dst_archive" : "dst_main";
    const destinationEmail = index % 2 === 0 ? "archive@example.com" : "main@example.com";
    return {
      id: `fin_bulk_${String(number).padStart(3, "0")}`,
      receiveLogId: null,
      aliasId: `als_bulk_${String(number).padStart(3, "0")}`,
      receivedAt: stamp,
      rcptTo: `${site.prefix}-${String(number).padStart(3, "0")}@${emailDomain}`,
      aliasStatus: "registered",
      routeType: "alias",
      mailFrom: `notifications@${site.domain}`,
      headerFrom: `${site.label} Notifications`,
      subject: `${site.label} delivery failed #${number}`,
      messageId: `<mock-failed-${number}@${site.domain}>`,
      rawSize: 12000 + number * 317,
      failedDestinations: [
        {
          destinationId,
          email: destinationEmail,
          errorCode: "FORWARD_FAILED",
          errorMessage: index % 3 === 0 ? "Mailbox temporarily unavailable" : "Policy rejected",
        },
      ],
      errorSummary: "Forward failed",
      r2Key: `failed-mails/2026/07/${day}/fin_bulk_${String(number).padStart(3, "0")}.eml`,
      status,
      createdAt: stamp,
      updatedAt: stamp,
    };
  }),
];

export type MockState = {
  aliases: Alias[];
  siteNumbering: Record<string, MockSiteNumbering>;
  failedItems: FailedInboxItem[];
  logs: ReceiveLog[];
  settings: Settings;
};

export type MockSiteNumbering = {
  nextNumber: number;
  updatedAt: string;
};

export const mockState: MockState = createInitialState();

export function resetMockState() {
  Object.assign(mockState, createInitialState());
}

function createInitialState(): MockState {
  return {
    aliases: structuredClone(initialAliases),
    siteNumbering: {
      "amazon.co.jp": {
        nextNumber: 13,
        updatedAt: "2026-07-27T14:20:00.000Z",
      },
      "github.com": {
        nextNumber: 5,
        updatedAt: "2026-07-26T09:15:00.000Z",
      },
      "example-bank.jp": {
        nextNumber: 3,
        updatedAt: "2026-07-24T17:40:00.000Z",
      },
      "old-shop.example": {
        nextNumber: 1,
        updatedAt: "2026-07-20T08:30:00.000Z",
      },
    },
    failedItems: structuredClone(initialFailedItems),
    logs: structuredClone(initialLogs),
    settings: {
      domains: [
        {
          id: "dom_main",
          domain: emailDomain,
          isDefault: true,
          verified: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "dom_extra",
          domain: "extra.example.com",
          isDefault: false,
          verified: true,
          createdAt: "2026-02-01T00:00:00.000Z",
          updatedAt: "2026-02-01T00:00:00.000Z",
        },
        {
          id: "dom_bad",
          domain: "mohu2.dev",
          isDefault: false,
          verified: false,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
        },
      ],
      emailWorkerMetricsUrl:
        "https://dash.cloudflare.com/mock-account/workers/services/view/maskly-email/production/metrics",
      defaultDestinationId: "dst_main",
      catchAllDestinationIds: ["dst_main"],
      defaultGenerationMode: "site_random",
      defaultSiteRandomLength: 6,
      defaultRandomLength: 12,
      defaultIncrementalPrefix: false,
      blockedSenderAddresses: ["spam@example.com"],
      blockedSenderDomains: ["tracking.example.org"],
      blockedSubjectPatterns: ["newsletter", "unsubscribe"],
      allBlockedSubjectPatterns: ["credential reset"],
      lastDestinationSyncAt: "2026-07-27T12:00:00.000Z",
      destinations: structuredClone(destinations),
    },
  };
}
