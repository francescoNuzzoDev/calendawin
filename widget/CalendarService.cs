using System.Text.Json;
using System.Text.Json.Nodes;
using Ical.Net;
using Ical.Net.CalendarComponents;

namespace CalendaWin.Widget;

/// <summary>An event occurrence in local time. For all-day events End is the exclusive end date.</summary>
internal sealed record CalEvent(string Title, string Location, DateTime Start, DateTime End, bool AllDay, string? MeetUrl = null);

internal static class CalendarService
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(20) };
    private static readonly TimeSpan RefreshEvery = TimeSpan.FromMinutes(10);
    private static readonly SemaphoreSlim FetchLock = new(1, 1);

    private static string ConfigFile => Path.Combine(Log.Folder, "widget.json");

    public static IReadOnlyList<CalEvent> Events { get; private set; } = Array.Empty<CalEvent>();
    public static DateTime? UpdatedAt { get; private set; }
    public static string? Error { get; private set; }
    /// <summary>Language chosen in the desktop app ("it" or "en"), null when unknown.</summary>
    public static string? Lang { get; private set; }

    // ---------- configuration ----------

    public static List<string> GetUrls()
    {
        try
        {
            if (File.Exists(ConfigFile))
            {
                var node = JsonNode.Parse(File.ReadAllText(ConfigFile));
                return node?["urls"]?.AsArray().Select(u => u?.GetValue<string>() ?? "").Where(u => u != "").ToList() ?? new();
            }
        }
        catch (Exception ex)
        {
            Log.Write($"Config read failed: {ex.Message}");
        }

        // First run: reuse the calendars of the CalendaWin desktop app, if it is set up
        var urls = ReadDesktopAppUrls();
        if (urls.Count > 0)
        {
            SaveUrls(urls);
        }
        return urls;
    }

    public static void SaveUrls(IEnumerable<string> urls)
    {
        Directory.CreateDirectory(Log.Folder);
        var clean = urls.Select(Normalize).Where(u => u != "").Distinct().ToList();
        File.WriteAllText(ConfigFile, JsonSerializer.Serialize(new { urls = clean }));
        UpdatedAt = null; // force a refetch
        _checkedAt = DateTime.MinValue;
    }

    public static string Normalize(string url)
    {
        url = url.Trim();
        if (url.StartsWith("webcal://", StringComparison.OrdinalIgnoreCase))
        {
            url = "https://" + url["webcal://".Length..];
        }
        return Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == "https" || u.Scheme == "http") ? url : "";
    }

    private static List<string> ReadDesktopAppUrls()
    {
        var roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        foreach (var dir in new[] { "CalendaWin", "calendawin", "Calendar Widget", "calendar-widget" })
        {
            try
            {
                var file = Path.Combine(roaming, dir, "config.json");
                if (!File.Exists(file)) continue;
                var cals = JsonNode.Parse(File.ReadAllText(file))?["calendars"]?.AsArray();
                var urls = cals?.Select(c => c?["url"]?.GetValue<string>() ?? "").Where(u => u != "").ToList();
                if (urls is { Count: > 0 }) return urls;
            }
            catch (Exception ex)
            {
                Log.Write($"Desktop config read failed: {ex.Message}");
            }
        }
        return new();
    }

    // ---------- fetching ----------

    // ---------- events shared by the CalendaWin desktop app (Google login, iCal links) ----------

    private static readonly TimeSpan DesktopMaxAge = TimeSpan.FromMinutes(30);
    private static DateTime _checkedAt;
    private static bool _usingDesktop;

    private static string DesktopEventsFile => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CalendaWin", "events.json");

    public static bool HasDesktopEvents => File.Exists(DesktopEventsFile);

    private sealed record DesktopData(List<CalEvent> Events, DateTime UpdatedAt, string? Error);

    private static DesktopData? ReadDesktopEvents()
    {
        try
        {
            if (!File.Exists(DesktopEventsFile)) return null;
            var root = JsonNode.Parse(File.ReadAllText(DesktopEventsFile));
            if (root is null) return null;
            Lang = root["lang"]?.GetValue<string>() is "it" or "en" ? root["lang"]!.GetValue<string>() : null;
            var updated = DateTime.Parse(root["updatedAt"]!.GetValue<string>(), null, System.Globalization.DateTimeStyles.RoundtripKind).ToLocalTime();
            var list = new List<CalEvent>();
            foreach (var e in root["events"]?.AsArray() ?? new JsonArray())
            {
                if (e is null) continue;
                bool allDay = e["allDay"]?.GetValue<bool>() ?? false;
                DateTime s, en;
                if (allDay)
                {
                    s = DateTime.ParseExact(e["startDay"]!.GetValue<string>(), "yyyy-MM-dd", null);
                    en = DateTime.ParseExact(e["endDay"]!.GetValue<string>(), "yyyy-MM-dd", null);
                }
                else
                {
                    s = DateTime.Parse(e["start"]!.GetValue<string>(), null, System.Globalization.DateTimeStyles.RoundtripKind).ToLocalTime();
                    en = DateTime.Parse(e["end"]!.GetValue<string>(), null, System.Globalization.DateTimeStyles.RoundtripKind).ToLocalTime();
                }
                var meet = e["meetUrl"]?.GetValue<string>();
                list.Add(new CalEvent(e["title"]?.GetValue<string>() ?? L10n.S("(senza titolo)", "(untitled)"), e["location"]?.GetValue<string>() ?? "", s, en, allDay,
                    Meeting.IsMeetingUrl(meet) ? meet : null));
            }
            var errors = root["errors"]?.AsArray().Select(x => x?.GetValue<string>()).Where(x => !string.IsNullOrEmpty(x)).ToList();
            return new DesktopData(
                list.OrderBy(e => e.Start).ThenByDescending(e => e.AllDay).ToList(),
                updated,
                errors is { Count: > 0 } ? string.Join(" · ", errors) : null);
        }
        catch (Exception ex)
        {
            Log.Write($"Desktop events read failed: {ex.Message}");
            return null;
        }
    }

    // The desktop file is cheap to re-read: check it every minute; downloads every 10
    public static bool IsStale => _usingDesktop
        ? DateTime.Now - _checkedAt > TimeSpan.FromMinutes(1)
        : UpdatedAt is null || DateTime.Now - _checkedAt > RefreshEvery;

    /// <summary>Loads events. Returns true when new data was loaded.</summary>
    public static async Task<bool> RefreshAsync(bool force = false)
    {
        if (!force && !IsStale) return false;
        if (!await FetchLock.WaitAsync(0)) return false; // a fetch is already running

        try
        {
            _checkedAt = DateTime.Now;
            var urls = GetUrls();

            // 1. Fresh events from the desktop app (includes Google calendars via OAuth)
            var desktop = ReadDesktopEvents();
            if (desktop is not null && (DateTime.Now - desktop.UpdatedAt < DesktopMaxAge || urls.Count == 0))
            {
                if (!_usingDesktop || desktop.UpdatedAt != UpdatedAt)
                {
                    Log.Write($"Loaded {desktop.Events.Count} events from the desktop app ({desktop.UpdatedAt:HH:mm})");
                }
                _usingDesktop = true;
                Events = desktop.Events;
                UpdatedAt = desktop.UpdatedAt;
                Error = DateTime.Now - desktop.UpdatedAt < DesktopMaxAge
                    ? desktop.Error
                    : L10n.S("dati non aggiornati: avvia l'app CalendaWin", "data is out of date: start the CalendaWin app");
                return true;
            }

            // 2. The widget's own iCal links
            _usingDesktop = false;
            if (urls.Count == 0)
            {
                Events = Array.Empty<CalEvent>();
                Error = null;
                return true;
            }

            var from = DateTime.Today.AddDays(-1);
            var to = DateTime.Today.AddDays(45);
            var results = await Task.WhenAll(urls.Select(u => FetchOneAsync(u, from, to)));

            var errors = results.Where(r => r.Error != null).Select(r => r.Error!).ToList();
            var events = results.SelectMany(r => r.Events)
                .OrderBy(e => e.Start).ThenByDescending(e => e.AllDay)
                .ToList();

            // When every calendar failed keep showing the last good data
            if (errors.Count < urls.Count || Events.Count == 0)
            {
                Events = events;
            }
            Error = errors.Count > 0 ? string.Join(" · ", errors) : null;
            UpdatedAt = DateTime.Now;
            return true;
        }
        finally
        {
            FetchLock.Release();
        }
    }

    private static async Task<(List<CalEvent> Events, string? Error)> FetchOneAsync(string url, DateTime from, DateTime to)
    {
        try
        {
            var text = await Http.GetStringAsync(url);
            return (Parse(text, from, to), null);
        }
        catch (Exception ex)
        {
            Log.Write($"Fetch failed for calendar: {ex.Message}");
            var msg = ex is HttpRequestException { StatusCode: { } code } ? $"HTTP {(int)code}" : L10n.S("calendario non raggiungibile", "calendar unreachable");
            return (new(), msg);
        }
    }

    internal static List<CalEvent> Parse(string ics, DateTime from, DateTime to)
    {
        var calendar = Calendar.Load(ics);
        var list = new List<CalEvent>();
        foreach (var occ in calendar.GetOccurrences(from, to))
        {
            if (occ.Source is not CalendarEvent ev) continue;
            if (string.Equals(ev.Status, "CANCELLED", StringComparison.OrdinalIgnoreCase)) continue;

            var start = occ.Period.StartTime;
            var end = occ.Period.EndTime ?? occ.Period.StartTime.Add(ev.Duration);
            bool allDay = ev.IsAllDay || !start.HasTime;

            DateTime s, e;
            if (allDay)
            {
                s = start.Value.Date;
                e = end.Value.Date;
                if (e <= s) e = s.AddDays(1);
            }
            else
            {
                s = start.AsSystemLocal;
                e = end.AsSystemLocal;
                if (e < s) e = s;
            }

            list.Add(new CalEvent(
                string.IsNullOrWhiteSpace(ev.Summary) ? L10n.S("(senza titolo)", "(untitled)") : ev.Summary.Trim(),
                ev.Location?.Trim() ?? "",
                s, e, allDay,
                // Google adds X-GOOGLE-CONFERENCE; other invites carry the link in the text
                Meeting.Find(ev.Properties["X-GOOGLE-CONFERENCE"]?.Value?.ToString(), ev.Location, ev.Description)));
        }
        return list;
    }
}
