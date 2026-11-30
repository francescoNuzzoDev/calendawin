using System.Text.RegularExpressions;

namespace CalendaWin.Widget;

/// <summary>
/// Video-call links in calendar events. Same rules as desktop/meeting.js: only well-known
/// meeting hosts over https, because these links come from invitations.
/// </summary>
internal static partial class Meeting
{
    private static readonly Regex[] Hosts =
    {
        new(@"^meet\.google\.com$"),
        new(@"^([a-z0-9-]+\.)?zoom\.us$"),
        new(@"^teams\.microsoft\.com$"),
        new(@"^teams\.live\.com$"),
    };

    [GeneratedRegex(@"https://[^\s""'<>\\]+")]
    private static partial Regex UrlInText();

    public static bool IsMeetingUrl(string? value) =>
        Uri.TryCreate(value?.Trim(), UriKind.Absolute, out var u)
        && u.Scheme == Uri.UriSchemeHttps
        && Hosts.Any(h => h.IsMatch(u.Host.ToLowerInvariant()));

    /// <summary>First meeting link among the values (explicit fields first, then free text).</summary>
    public static string? Find(params string?[] values)
    {
        foreach (var v in values)
        {
            if (string.IsNullOrWhiteSpace(v)) continue;
            if (IsMeetingUrl(v)) return v.Trim();
            foreach (Match m in UrlInText().Matches(v))
            {
                var url = m.Value.TrimEnd(')', '.', ',', ';');
                if (IsMeetingUrl(url)) return url;
            }
        }
        return null;
    }

    public static string Provider(string url)
    {
        var host = new Uri(url).Host;
        if (host == "meet.google.com") return "Meet";
        if (host.EndsWith("zoom.us", StringComparison.OrdinalIgnoreCase)) return "Zoom";
        return "Teams";
    }
}
