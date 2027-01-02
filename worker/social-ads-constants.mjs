// Constants of the Apex ads features (spend and cost per lead, and "Boost this post"). One file, so each number and
// each word sent to Meta has its source next to it. Every page below was re-read on 01/02/2027 (January 2, 2027).
// PROVEN = the page says it. UNPROVEN = the page does not say it; it is proven on a live test before anyone relies on it.
//
// Graph version: the social code (worker/social-meta.mjs GRAPH_VERSION) is v27.0 and every call here uses it through
// metaGraph. The older Lead Sync block in worker/index.js (META.graph_version) is v25.0 and is never used by this file.

// Campaign: https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group (read 01/02/2027)
// PROVEN: only special_ad_categories is marked required; status accepts only ACTIVE or PAUSED at creation;
// DELETED and ARCHIVED are for updates. objective values include OUTCOME_ENGAGEMENT, OUTCOME_TRAFFIC, OUTCOME_AWARENESS.
export const CAMPAIGN_OBJECTIVE = "OUTCOME_ENGAGEMENT";
// UNPROVEN on a live account: if Meta refuses the first, the next is tried and the one that worked is recorded on the ledger.
export const CAMPAIGN_OBJECTIVE_FALLBACKS = ["OUTCOME_TRAFFIC", "OUTCOME_AWARENESS"];
export const SPECIAL_AD_CATEGORIES = [];        // PROVEN: [] or NONE when the ads are not in a special category

// Ad set: https://developers.facebook.com/docs/marketing-api/reference/ad-campaign (read 01/02/2027; the last 37,380 characters
// of that page were read on the same date through a second fetch and add nothing about targeting_automation).
// PROVEN: name (max 400) required; daily_budget or lifetime_budget greater than 0, in the smallest currency unit (cents);
// end_time required with lifetime_budget; bid_amount only for LOWEST_COST_WITH_BID_CAP or COST_CAP; POST_ENGAGEMENT is
// in the optimization_goal enum, and the page's Outcome-Driven Ads table maps Engagement with destination ON_POST to
// POST_ENGAGEMENT (also IMPRESSIONS or REACH).
export const ADSET_BILLING_EVENT = "IMPRESSIONS";
export const ADSET_BID_STRATEGY = "LOWEST_COST_WITHOUT_CAP";
export const ADSET_OPTIMIZATION_GOAL = "POST_ENGAGEMENT";
// The optimization goal that goes with each objective if Meta refuses the first one. UNPROVEN pairings (the page's Outcome-Driven
// Ads table is not reproduced in the text read): engagement maps to POST_ENGAGEMENT (PROVEN on the ad set page); the other two are
// the likely goals from the enum and are proven live. Whatever Meta answers is shown with the call name.
export const GOAL_FOR_OBJECTIVE = { OUTCOME_ENGAGEMENT: "POST_ENGAGEMENT", OUTCOME_TRAFFIC: "LINK_CLICKS", OUTCOME_AWARENESS: "REACH" };
// Currencies whose smallest unit is one hundredth. Other currencies (for example JPY, which has no cents) are refused with the code
// shown, because the smallest-unit maths would be wrong. Nothing is ever converted.
export const TWO_DECIMAL_CURRENCIES = ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "BRL", "MXN", "CHF", "SEK", "NOK", "DKK", "PLN", "SGD", "HKD", "ZAR", "INR", "ILS", "AED", "THB", "MYR", "PHP", "TRY", "ARS", "COP", "CZK", "RON"];
export const ADSET_DESTINATION_TYPE = "ON_POST";
export const ADSET_NAME_MAX = 400;              // PROVEN
// UNPROVEN: the promoted_object for a post engagement ad set. The page lists page_id only for PAGE_LIKES, OFFER_CLAIMS and
// LEAD_GENERATION. {"page_id": PAGE} is the likely form and is sent; if Meta refuses it the refusal is shown with the call name.
export const ADSET_PROMOTED_OBJECT_KEY = "page_id";
// UNPROVEN: the page does not mention targeting_automation.advantage_audience at all. It is not sent first. If Meta answers a
// missing targeting_automation error, the ad set call is repeated once with {"advantage_audience": 0} and the ledger records it.
export const ADVANTAGE_AUDIENCE_RETRY = { advantage_audience: 0 };

// Targeting: https://developers.facebook.com/docs/marketing-api/audiences/reference/basic-targeting (read 01/02/2027)
// PROVEN: at least one country is required; age_min defaults to 18 and must be 13 or higher; age_max must be 65 or lower.
export const TARGET_COUNTRIES = ["US"];
export const TARGET_AGE_MIN = 18;
export const TARGET_AGE_MAX = 65;

// Budget: on the ad set page, the illustrative daily minimum for LOWEST_COST_WITHOUT_CAP is $2.50 for clicks, likes or video views
// and the US doubles it, so about $5.00. That is a product floor here; Meta's own error is always shown and always wins.
export const FLOOR_DAILY_CENTS = 500;           // $5.00 a day (product choice)
export const CEILING_DAILY_CENTS = 5000;        // $50.00 a day (fat finger guard, product choice)
export const CEILING_TOTAL_CENTS = 50000;       // $500.00 in total per boost (fat finger guard, product choice)
export const DAYS_MIN = 1;
export const DAYS_MAX = 30;
export const NAME_PREFIX = "Apex boost";

// Creative: https://developers.facebook.com/docs/marketing-api/reference/ad-creative (read 01/02/2027)
// PROVEN: object_story_id is "postOwnerID_postID" (the Page id, an underscore, the post id). The example sends name and object_story_id.
// UNPROVEN: the Instagram combination (source_instagram_media_id with instagram_user_id). The page gives no example, so
// Instagram boost is not built and an Instagram item says it is coming soon.
export const INSTAGRAM_BOOST_BUILT = false;

// Ad: https://developers.facebook.com/docs/marketing-api/reference/adgroup (read 01/02/2027)
// PROVEN: name, adset_id and creative ({"creative_id": id}) are required; only ACTIVE and PAUSED are valid at creation;
// a new ad enters Meta's review before it can run. Error codes listed: 100, 105, 190, 194, 200, 368, 500, 613, 2635, 80004.
export const STATUS_PAUSED = "PAUSED";
export const STATUS_DELETED = "DELETED";        // PROVEN: a POST to /{campaign_id} with status DELETED removes it (ad-campaign-group page)

// Insights: https://developers.facebook.com/docs/marketing-api/insights (read 01/02/2027)
// PROVEN: the edge /{ad-account-id}/insights; numeric values come back as strings; date_preset=last_7d exists; the default is about 30 days.
// UNPROVEN on that page: level, actions, cost_per_action_type, time_range. They are the standard fields and are proven on a live answer.
export const INSIGHTS_FIELDS = "campaign_id,campaign_name,spend,impressions,clicks,actions,cost_per_action_type";
export const INSIGHTS_LEVEL = "campaign";
export const RANGES = { "7d": "last_7d", "30d": "last_30d", "month": "this_month" };   // UNPROVEN: the preset names beyond last_7d
export const CACHE_MS = 15 * 60000;             // product choice: a screen open never loops on Meta

// Ad accounts of the login: GET /me/adaccounts. The user adaccounts reference page returned 404 on 01/02/2027, so the field list
// below is UNPROVEN and is proven on a live answer. account_status 1 = active is commonly cited and UNPROVEN.
export const ADACCOUNT_FIELDS = "id,name,account_status,currency";
export const ADACCOUNT_ACTIVE = 1;

// Permissions: https://developers.facebook.com/docs/permissions/ (read 01/02/2027)
// PROVEN: ads_management depends on pages_read_engagement and pages_show_list; ads_read needs none; email reads the person's primary email.
// Access tier: https://developers.facebook.com/docs/marketing-api/overview/authorization (read 01/02/2027)
// PROVEN: Limited is "for development only" until 500 successful calls in 15 days with under 15% errors. The page names no error
// code for a tier refusal, so that refusal is recognised by Meta's words and shown calmly (UNPROVEN which code it carries).
export const ADS_MANAGER_URL = "https://adsmanager.facebook.com/adsmanager/manage/ads?act=";

export const IDEMPOTENCY_MS = 10 * 60000;       // one boost per item and ad account inside 10 minutes
export const HTTP_TIMEOUT_MS = 15000;
