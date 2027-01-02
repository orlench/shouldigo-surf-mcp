# Should I Go? surf data

Look up a beach, display its surf verdict and best local window, or find a better nearby break. Websites and native apps can read the HTTPS JSON API. AI clients can connect to the hosted Model Context Protocol (MCP) server. Both use the forecast engine behind [Should I Go?](https://shouldigo.surf).

For a shareable setup guide, send [Should I Go? developer docs](https://shouldigo.surf/docs). It includes the server URL, client configuration, and a first forecast to try.

## Connect an AI client

Add `https://api.shouldigo.surf/mcp` as a remote **Streamable HTTP** server. The hosted service accepts the 2026-07-28 protocol and older clients that start with `initialize`. No API key is required.

For a client that accepts only stdio, use Node 20.19+ and the [2.2.0 bridge](https://github.com/orlench/shouldigo-surf-mcp/tree/v2.2.0). It forwards protocol, method and tool or prompt names on each request for clients using the 2026-07-28 protocol.

```json
{
  "mcpServers": {
    "shouldigo-surf": {
      "command": "npx",
      "args": ["-y", "--package=https://github.com/orlench/shouldigo-surf-mcp/archive/refs/tags/v2.2.0.tar.gz", "shouldigo-surf-mcp"]
    }
  }
}
```

The npm 2.1.0 bridge supports clients that use `initialize` or negotiate a fallback. Use the hosted URL or the 2.2.0 bridge if your client requires 2026-07-28.

Example prompt: “I’m at Kuta Beach in Bali. When is the best window to paddle out, and is there a meaningfully better beach nearby?” Clients can discover the input and output schemas with `tools/list`. Read `structuredContent` on success and check `isError` before using a tool result. Text-only clients receive the same data as JSON text. The existing `surf_check` and `surf_trip` prompts are available.

## Build a surf school widget

The public HTTPS base is `https://api.shouldigo.surf/api/v1`. It supports anonymous, credential-free browser reads and server-side requests. Coordinates should come from a known venue or the surfer’s permissioned location. Distances are straight-line kilometres.

```sh
curl -fsS 'https://api.shouldigo.surf/api/v1/spots?q=Kuta%20Beach&region=Bali&country=Indonesia'
curl -fsS 'https://api.shouldigo.surf/api/v1/spots/kuta_beach_s8_7150_e115_1650/forecast?include=wind,waves,timeline'
```

For a minimal website widget, add a link with `id="surf-forecast"` to your page and run the following JavaScript in a module script. It finds the closest beach to the school, then displays the verdict and window in that beach’s time zone. The link opens the full forecast. The example removes the window when it ends and clears the verdict at the forecast deadline, with no extra network request.

```js
const api = 'https://api.shouldigo.surf/api/v1';
const link = document.querySelector('#surf-forecast');
try {
  const response = await fetch(api + '/nearest?lat=-8.715&lon=115.165&radiusKm=10&include=');
  if (!response.ok) throw new Error(String(response.status));
  const forecast = await response.json();
  link.href = forecast.spot.url;
  const best = forecast.bestWindow;
  const expires = Date.parse(forecast.validUntil);
  const local = new Intl.DateTimeFormat('en', {
    timeZone: forecast.timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit'
  });
  function showForecast() {
    const now = Date.now();
    if (forecast.status !== 'available' || !(expires > now)) {
      link.textContent = forecast.spot.name + ' — check the latest forecast.';
      link.title = '';
      return;
    }
    const end = Date.parse(best?.endsAt);
    const start = Date.parse(best?.startsAt);
    const showWindow = end > now && start < end;
    const windowText = showWindow ? ' Best window ' + local.formatRange(start, end) + '.' : '';
    link.textContent = forecast.spot.name + ' — ' + forecast.verdict + windowText;
    link.title = 'Should I Go? forecast updated ' + new Date(forecast.generatedAt).toLocaleString();
    setTimeout(showForecast, (showWindow ? Math.min(end, expires) : expires) - now);
  }
  showForecast();
} catch {
  link.href = 'https://shouldigo.surf';
  link.textContent = 'See the latest forecast on Should I Go?';
}
```

To offer an alternative after rendering the forecast, call `/spots/{spotId}/alternative`. Display the returned recommendation only when `alternative` is non-null and its `validUntil` Unix timestamp in milliseconds is still in the future. An empty recommendation is a normal result.

## Data reference

| MCP tool | GET path relative to the API base | Coverage and result |
|---|---|---|
| `list_spots` | `/spots` | Public catalog. Filter with `hasCamera: true` to find covered spots, including after dark. Search with `q`, `country`, `region`, or a `lat`/`lon` pair. Coordinates sort by distance. Default radius 150 km, maximum 500. Use `limit` (1–100), `offset`, and the returned `nextOffset` until null. `total` is the size of the filtered result. |
| `find_nearest_spot` | `/nearest` | Requires both coordinates. Returns the nearest beach, distance, and forecast in one call. |
| `check_conditions` | `/spots/{spotId}/forecast` | Core verdict, score, confidence, explanation, local best window, timestamp and link. Optional sections below. |
| `get_nearby_alternative` | `/spots/{spotId}/alternative` | One eligible nearby break and the reason to consider it. Returns `null` when the product’s recommendation thresholds or data requirements are unmet. |
| `get_daily_rankings` | `/rankings/{market}` | Today’s curated spots in a supported market. The schema enumerates market slugs. Refresh by `validUntil`. Leave null scores unranked. If present, `alignment` describes the current wind or swell angle. Use `bestWindow` for timing. |
| `get_beach_camera` | `/spots/{spotId}/camera` | Check photo coverage. Offer the hosted `viewerUrl` only on request when `state` is `daylight`. The link is null for `dark`, `unavailable` and `unsupported`. The viewer checks for a fresh still when opened and shows its source and local time. |
| `get_surf_events` | `/events` | Contest venues and scheduled windows. Supply `spotId` for official status at a covered venue. An empty statuses object means no active status was available. |

Forecast `include` accepts a comma-separated string in HTTPS or an array in MCP. Omitting it adds `conditions` and `gear`. Request `include=` or `[]` for core fields only. Choose `waves`, `wind`, `weather` or `tide` individually, or request `conditions` for all four. Other sections are `timeline` (forecast blocks over the next 24 hours), `gear` (board and wetsuit), `breakdown` (score factors), `guide` (spot details where available), and `sources` (provider and retrieval time).

Wave and tide heights are metres, wave periods are seconds, wind is km/h, and temperatures are °C. Scores and confidence use 0–100. Machine-readable window timestamps are UTC, labels use the spot's IANA time zone. Fields can be null when coverage is missing. `generatedAt` is forecast assembly time. The normal forecast cache lasts ten minutes. Use `ageSeconds` and `status` for freshness. Provider retrieval times and sensor observation times are different. The [live OpenAPI reference](https://api.shouldigo.surf/api/v1/openapi.json) and MCP tool schemas are generated from the same definitions.

### Interpreting forecasts

Keep the exact ID returned by `list_spots`. A name search puts exact spellings first and accepts common punctuation and accent variants. With coordinates, the nearest matching pin comes first. Separate pins can share a name or a guide. When present, show `locationHint` beside the spot name. It gives a nearby town or the pin’s position relative to other pins with the same name and region. It does not indicate the surfer’s location. Keep the returned ID for forecasts, camera checks and saved spots. Check the region and location before choosing. When an older name matches several beaches, search with saved coordinates or ask the surfer to choose. A poor current verdict can have a better daylight `bestWindow` later. Current confidence counts contributing wave and wind sources. Future-only data cannot improve it. Omit a null `gear.board` when height or period is unavailable.

Use `daylight` for the current light and `outlook.hours[].daylight` for future hours. At high latitudes the sun can stay above or below the horizon all day. A null `outlook.sunset` alone cannot distinguish these cases.

With `include: ["timeline"]`, show the selected hour’s `heightM` and `measure` from `outlook.hours`. A low height score can mean waves are too large or too small. Distinguish breaking surf (`surf`), swell (`swell`) and combined seas (`combined`). Refresh by `outlook.validUntil` or the next UTC hour, whichever comes first. If an update fails, show the previous reading’s age and keep it only until its original deadline. Hide expired readings, direction arrows and actions. Use the [partner guide](https://shouldigo.surf/docs) for missing readings and photo freshness.

### Compare beaches at the same hour

The [Garmin watch app](https://shouldigo.surf/garmin/) shows a Now verdict and an Hours chart. To build a similar comparison, resolve each beach with `list_spots`. Call `check_conditions` with `include: ["timeline"]` for each public ID. Match `outlook.hours[].time` by instant, even when local time zones differ or a clock hour repeats. Leave a gap when there is no match. Use each beach’s local clock, daylight, score, `heightM` and `measure` for that reading. Keep the current verdict separate. Discard expired guidance.

Watch setup requires Should I Go? on Android and Garmin Connect. Up to five beaches can be synced from the phone. The public tools cannot read or change watch lists, perform sync or access diagnostics. See [watch guidance for partners](https://shouldigo.surf/docs#garmin).

## Limits, errors and attribution

The default ceiling is 200 requests per 15 minutes per IP. Read the returned rate-limit headers and honor `Retry-After` on HTTP 429. Cache by spot and requested sections, render the core forecast first, and request extras as needed. A shared partner backend consumes a shared IP allowance. Contact [support](mailto:support@shouldigo.surf) for larger integrations.

| HTTP result | How to handle it |
|---|---|
| 200 with empty list, null alternative, or unavailable forecast | Show the corresponding empty state. |
| 400 | Correct invalid arguments, such as a missing coordinate or an unknown section. |
| 404 | Choose a public spot, covered venue, or a location in range. |
| 429 | Wait for the retry interval. |
| 503 | Retry later with backoff. |

Link back to the returned spot URL and credit Should I Go? when displaying a forecast. Preserve applicable source credits. Contact support about bulk redistribution or commercial data licensing. The MIT license covers the npm bridge source code.

## Measurement and migration

Anonymous access is available for every tool. For named integration reporting, request an optional key from [support](mailto:support@shouldigo.surf). Configure the private `X-Shouldigo-Partner-Key` header on your remote MCP client or backend JSON requests. For the npm bridge (2.1.0+), set `SHOULDIGO_PARTNER_KEY` in the MCP process environment. Keep the key in your backend or private client configuration. An unrecognized key returns HTTP 400. Omit it for anonymous access.

The weekly report counts first and repeat forecast deliveries by integration. Known directory checks and internal verification are reported separately. During initialization the service recognizes common client software families. Unknown software is grouped together.

The service measures data calls separately from protocol setup. Usage records include tool, interface, requested sections and filter types, resolved public beach or market, successful search match counts, outcome, and server duration. They omit prompts, raw search strings, precise user coordinates, user identifiers, and returned forecast payloads. The operator retains the usage records for one year. HTTPS infrastructure has its own request logs.

Version 2 keeps the three original tool names and both prompts. Forecasts now include structured fields. Spot listings are paginated. Nearest-beach queries require the surfer’s coordinates. Older package versions continue to use the legacy endpoints. New integrations should use the hosted URL or version 2.

## Check a beach photo

Try “Which nearby beaches have cameras? Share a link to check the closest one if it’s daylight.” Supply coordinates when asked. Use `list_spots` with `hasCamera` and then call `get_beach_camera` with the returned ID.

```sh
curl 'https://api.shouldigo.surf/api/v1/spots?hasCamera=true&limit=5'
curl 'https://api.shouldigo.surf/api/v1/spots/cowells_n36_9592_w122_0249/camera'
```

Do not prefetch the viewer or assume it has a usable frame. The tool returns metadata and a link. Photo age is independent of the forecast. A listed camera can show a different section of the beach. Keep the displayed source credit and time in the beach’s `timeZone`. If `timestampBasis` is `updated`, the provider updated the image within 900 seconds and the exact capture time is unknown. Other sources have a `maxAgeSeconds` of 120 or 2700. It is null without coverage. When `fallbackTiming` is present, the viewer applies the alternate clock if it switches cameras. Hide the link if `viewerUrl` is null.
