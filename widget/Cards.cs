using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.Windows.Widgets;
using static CalendaWin.Widget.L10n;

namespace CalendaWin.Widget;

/// <summary>Builds the Adaptive Cards shown in the Widgets board.</summary>
internal static class Cards
{
    private static CultureInfo It => Culture;
    private const string GoogleCalendarUrl = "https://calendar.google.com/calendar/r";
    // Opens the desktop app's settings (protocol declared in the Store package manifest)
    private const string AppSettingsUrl = "calendawin://settings";

    // ---------- entry points ----------

    public static string Settings(IReadOnlyList<string> urls, string? error = null)
    {
        var body = new JsonArray
        {
            Text(S("Account Google", "Google accounts"), weight: "Bolder"),
            Text(S("Si collegano nell'app CalendaWin: il widget mostra gli stessi calendari.", "They are connected in the CalendaWin app: the widget shows the same calendars."), size: "Small", wrap: true),
            OpenAppButton(),
            Text(S("Link iCal (facoltativo)", "iCal links (optional)"), weight: "Bolder", spacing: "Large"),
            Text(S("Solo se non usi l'app: incolla l'indirizzo segreto in formato iCal di ogni calendario, uno per riga.", "Only if you don't use the app: paste the secret address in iCal format of each calendar, one per line."), size: "Small", wrap: true),
            Text(S("Google Calendar sul web → Impostazioni → il tuo calendario → Integra calendario.", "Google Calendar on the web → Settings → your calendar → Integrate calendar."), size: "Small", subtle: true, wrap: true),
            new JsonObject
            {
                ["type"] = "Input.Text",
                ["id"] = "urls",
                ["isMultiline"] = true,
                ["placeholder"] = "https://calendar.google.com/calendar/ical/…/basic.ics",
                ["value"] = string.Join("\n", urls),
            },
        };
        if (error != null) body.Add(Text(error, size: "Small", color: "Attention", wrap: true));
        var actions = new JsonArray { Execute("save", S("Salva", "Save")), Execute("cancel", S("Annulla", "Cancel")) };
        return Card(body, actions, selectUrl: null);
    }

    public static string NotConfigured()
    {
        var body = new JsonArray
        {
            Text("CalendaWin", weight: "Bolder"),
            Text(S("Nessun calendario collegato. Accedi con Google nell'app CalendaWin.", "No calendar connected. Sign in with Google in the CalendaWin app."), size: "Small", subtle: true, wrap: true),
        };
        var actions = new JsonArray
        {
            new JsonObject { ["type"] = "Action.OpenUrl", ["title"] = S("Apri CalendaWin", "Open CalendaWin"), ["url"] = AppSettingsUrl },
            Execute("customize", S("Link iCal", "iCal links")),
        };
        return Card(body, actions, selectUrl: null);
    }

    public static string Agenda(WidgetSize size, IReadOnlyList<CalEvent> events, DateTime now, DateTime? updatedAt, string? error)
    {
        return size switch
        {
            WidgetSize.Small => Small(events, now, error),
            WidgetSize.Medium => Medium(events, now, error),
            _ => Large(events, now, updatedAt, error),
        };
    }

    // ---------- layouts ----------

    private static string Small(IReadOnlyList<CalEvent> events, DateTime now, string? error)
    {
        var body = new JsonArray();
        var next = NextEvent(events, now);
        if (next is null)
        {
            body.Add(Text(S("PROSSIMO", "NEXT"), size: "Small", weight: "Bolder", subtle: true));
            body.Add(EmptyOrError(error));
        }
        else
        {
            body.Add(NextHeader(next, now));
            body.Add(Text(next.Title, size: "Medium", weight: "Bolder", wrap: true, maxLines: 2, spacing: "Small"));
            body.Add(Text(When(next, now), size: "Small", subtle: true, spacing: "None"));
        }
        return Card(body, null, GoogleCalendarUrl);
    }

    private static string Medium(IReadOnlyList<CalEvent> events, DateTime now, string? error)
    {
        var body = new JsonArray { Text(Cap(now.ToString("dddd d MMMM", It)), weight: "Bolder") };

        var current = CurrentEvent(events, now);
        if (current is not null)
        {
            body.Add(NowLine(current));
            if (current.MeetUrl is { } nowUrl) body.Add(Join(nowUrl));
        }

        var next = NextEvent(events, now);
        if (next is null)
        {
            body.Add(EmptyOrError(error));
            return Card(body, null, GoogleCalendarUrl);
        }

        var block = new JsonObject
        {
            ["type"] = "Container",
            ["spacing"] = "Medium",
            ["items"] = new JsonArray
            {
                NextHeader(next, now),
                Text(next.Title, size: "Medium", weight: "Bolder", wrap: false, spacing: "None"),
                Text(When(next, now) + (Place(next) != "" ? $" · {Place(next)}" : ""), size: "Small", subtle: true, spacing: "None"),
            },
        };
        if (next.MeetUrl is { } nextUrl) block["items"]!.AsArray().Add(Join(nextUrl));
        body.Add(block);

        // events is sorted: what follows the next one (less room when join buttons are shown)
        int buttons = (current?.MeetUrl != null ? 1 : 0) + (next.MeetUrl != null ? 1 : 0);
        var later = events.SkipWhile(e => !ReferenceEquals(e, next)).Skip(1).Take(Math.Max(0, 2 - buttons)).ToList();
        if (later.Count > 0)
        {
            body.Add(Text(S("POI", "LATER"), size: "Small", weight: "Bolder", subtle: true, spacing: "Medium"));
            foreach (var e in later)
            {
                var label = e.AllDay ? DayLabel(e.Start, now) : $"{DayLabel(e.Start, now)} {e.Start:HH:mm}";
                body.Add(Row(label, e.Title, null, spacing: "Small", timeWidth: 104));
            }
        }
        return Card(body, null, GoogleCalendarUrl);
    }

    private static string Large(IReadOnlyList<CalEvent> events, DateTime now, DateTime? updatedAt, string? error)
    {
        var body = new JsonArray
        {
            new JsonObject
            {
                ["type"] = "ColumnSet",
                ["columns"] = new JsonArray
                {
                    Column("auto", Text(now.Day.ToString(It), size: "ExtraLarge", weight: "Bolder", color: "Accent"), verticalCenter: true),
                    Column("stretch", new JsonArray
                    {
                        Text(Cap(now.ToString("dddd", It)), weight: "Bolder"),
                        Text(Cap(now.ToString("MMMM yyyy", It)), size: "Small", subtle: true, spacing: "None"),
                    }, verticalCenter: true),
                },
            },
        };

        var current = CurrentEvent(events, now);
        if (current is not null)
        {
            body.Add(NowLine(current));
            if (current.MeetUrl is { } nowUrl) body.Add(Join(nowUrl));
        }
        var next = NextEvent(events, now);

        const int maxRows = 9;
        int rows = 0;
        bool any = false;
        for (int i = 0; i < 14 && rows < maxRows; i++)
        {
            var day = now.Date.AddDays(i);
            var dayEvents = events.Where(e => Covers(e, day)).ToList();
            if (i == 0) dayEvents = dayEvents.Where(e => e.AllDay || e.End > now).ToList();
            if (dayEvents.Count == 0) continue;

            any = true;
            var label = i == 0 ? S("OGGI", "TODAY") : i == 1 ? S("DOMANI", "TOMORROW") : day.ToString("dddd d MMMM", It).ToUpper(It);
            body.Add(Text(label, size: "Small", weight: "Bolder", subtle: i > 0, color: i == 0 ? "Accent" : null, spacing: "Medium"));
            foreach (var e in dayEvents)
            {
                if (rows++ >= maxRows) break;
                var detail = string.Join(" · ", new[] { Place(e), e.MeetUrl != null ? Meeting.Provider(e.MeetUrl) : "" }.Where(s => s != ""));
                body.Add(Row(TimeLabel(e, day), e.Title, detail, spacing: "Small", timeWidth: 52));
                if (ReferenceEquals(e, next) && e.MeetUrl is { } nextUrl) body.Add(Join(nextUrl));
            }
        }
        if (!any) body.Add(EmptyOrError(error));

        var foot = error is not null && any ? S($"Errore: {error}", $"Error: {error}") : updatedAt is { } u ? S($"Aggiornato alle {u:HH:mm}", $"Updated at {u:HH:mm}") : "";
        if (foot != "") body.Add(Text(foot, size: "Small", subtle: error is null, color: error is null ? null : "Attention", spacing: "Medium"));

        return Card(body, new JsonArray { Execute("refresh", S("Aggiorna", "Refresh")) }, GoogleCalendarUrl);
    }

    // ---------- event helpers ----------

    private static CalEvent? CurrentEvent(IReadOnlyList<CalEvent> events, DateTime now) =>
        events.FirstOrDefault(e => !e.AllDay && e.Start <= now && e.End > now);

    private static CalEvent? NextEvent(IReadOnlyList<CalEvent> events, DateTime now) =>
        events.FirstOrDefault(e => e.Start > now);

    private static bool Covers(CalEvent e, DateTime day)
    {
        var dayEnd = day.AddDays(1);
        if (e.AllDay) return e.Start < dayEnd && e.End > day;
        return e.Start < dayEnd && (e.End > day || (e.End == e.Start && e.Start >= day));
    }

    private static string Relative(DateTime target, DateTime now)
    {
        int mins = (int)Math.Round((target - now).TotalMinutes);
        if (mins < 1) return S("adesso", "now");
        if (mins < 60) return S($"tra {mins} min", $"in {mins} min");
        int days = (target.Date - now.Date).Days;
        if (days <= 1)
        {
            int h = mins / 60, m = mins % 60;
            return m != 0 && h < 10 ? S($"tra {h} h {m} min", $"in {h} h {m} min") : S($"tra {h} h", $"in {h} h");
        }
        return S($"tra {days} giorni", $"in {days} days");
    }

    private static string DayLabel(DateTime d, DateTime now)
    {
        if (d.Date == now.Date) return S("Oggi", "Today");
        if (d.Date == now.Date.AddDays(1)) return S("Domani", "Tomorrow");
        return d.ToString("ddd d MMM", It);
    }

    private static string When(CalEvent e, DateTime now) =>
        e.AllDay ? $"{DayLabel(e.Start, now)} · {S("Giornata intera", "All day")}" : $"{DayLabel(e.Start, now)} · {e.Start:HH:mm} – {e.End:HH:mm}";

    private static string TimeLabel(CalEvent e, DateTime? day = null)
    {
        if (e.AllDay) return S("Giornata", "All day");
        if (day is { } d && e.Start.Date < d.Date) return e.End.Date == d.Date ? $"→ {e.End:HH:mm}" : S("Giornata", "All day");
        return e.Start.ToString("HH:mm", It);
    }

    private static string Cap(string s) => s.Length == 0 ? s : char.ToUpper(s[0], It) + s[1..];

    // ---------- card building blocks ----------

    private static JsonObject NextHeader(CalEvent next, DateTime now) => new()
    {
        ["type"] = "ColumnSet",
        ["columns"] = new JsonArray
        {
            Column("stretch", Text(S("PROSSIMO", "NEXT"), size: "Small", weight: "Bolder", subtle: true)),
            Column("auto", Text(Relative(next.Start, now), size: "Small", weight: "Bolder", color: "Accent")),
        },
    };

    private static JsonObject NowLine(CalEvent current) =>
        Text(S($"● In corso: {current.Title} · fino alle {current.End:HH:mm}", $"● Now: {current.Title} · until {current.End:HH:mm}"), size: "Small", color: "Good", spacing: "Small");

    private static JsonObject EmptyOrError(string? error) => error is null
        ? Text(S("Nessun evento in programma", "Nothing scheduled"), size: "Small", subtle: true, wrap: true)
        : Text(S($"Errore: {error}", $"Error: {error}"), size: "Small", color: "Attention", wrap: true);

    private static JsonObject Row(string time, string title, string? location, string spacing, int timeWidth)
    {
        var right = new JsonArray { Text(title, size: "Small", weight: "Bolder") };
        if (!string.IsNullOrEmpty(location)) right.Add(Text(location, size: "Small", subtle: true, spacing: "None"));
        return new JsonObject
        {
            ["type"] = "ColumnSet",
            ["spacing"] = spacing,
            ["columns"] = new JsonArray
            {
                Column($"{timeWidth}px", Text(time, size: "Small", subtle: true)),
                Column("stretch", right),
            },
        };
    }

    private static JsonObject Column(string width, JsonNode content, bool verticalCenter = false)
    {
        var items = content as JsonArray ?? new JsonArray { content };
        var col = new JsonObject { ["type"] = "Column", ["width"] = width, ["items"] = items };
        if (verticalCenter) col["verticalContentAlignment"] = "Center";
        return col;
    }

    private static JsonObject Text(string text, string? size = null, string? weight = null, bool subtle = false,
        bool wrap = false, int maxLines = 0, string? color = null, string? spacing = null)
    {
        var t = new JsonObject { ["type"] = "TextBlock", ["text"] = text };
        if (size != null) t["size"] = size;
        if (weight != null) t["weight"] = weight;
        if (subtle) t["isSubtle"] = true;
        if (wrap) t["wrap"] = true;
        if (maxLines > 0) t["maxLines"] = maxLines;
        if (color != null) t["color"] = color;
        if (spacing != null) t["spacing"] = spacing;
        return t;
    }

    private static JsonObject OpenAppButton() => new()
    {
        ["type"] = "ActionSet",
        ["actions"] = new JsonArray
        {
            new JsonObject { ["type"] = "Action.OpenUrl", ["title"] = S("Apri CalendaWin", "Open CalendaWin"), ["url"] = AppSettingsUrl },
        },
    };

    /// <summary>Opens the call in the browser.</summary>
    private static JsonObject Join(string url) => new()
    {
        ["type"] = "ActionSet",
        ["spacing"] = "Small",
        ["actions"] = new JsonArray
        {
            new JsonObject { ["type"] = "Action.OpenUrl", ["title"] = S($"Partecipa a {Meeting.Provider(url)}", $"Join {Meeting.Provider(url)}"), ["url"] = url },
        },
    };

    // Teams and Zoom invites often put the call link in the location: don't show it as a place
    private static string Place(CalEvent e) =>
        e.Location.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || e.Location.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            ? "" : e.Location;

    private static JsonObject Execute(string verb, string title) =>
        new() { ["type"] = "Action.Execute", ["verb"] = verb, ["title"] = title };

    private static string Card(JsonArray body, JsonArray? actions, string? selectUrl)
    {
        var card = new JsonObject
        {
            ["type"] = "AdaptiveCard",
            ["$schema"] = "http://adaptivecards.io/schemas/adaptive-card.json",
            ["version"] = "1.5",
            ["verticalContentAlignment"] = "Top",
            ["body"] = body,
        };
        if (actions is { Count: > 0 }) card["actions"] = actions;
        if (selectUrl != null) card["selectAction"] = new JsonObject { ["type"] = "Action.OpenUrl", ["url"] = selectUrl };
        return card.ToJsonString();
    }
}
