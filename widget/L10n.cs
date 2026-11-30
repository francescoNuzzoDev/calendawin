using System.Globalization;

namespace CalendaWin.Widget;

/// <summary>Italian or English: the desktop app's language when known, else the Windows display language.</summary>
internal static class L10n
{
    private static readonly CultureInfo ItCulture = new("it-IT");
    private static readonly CultureInfo EnCulture = new("en-GB");

    public static bool English =>
        (CalendarService.Lang ?? CultureInfo.CurrentUICulture.TwoLetterISOLanguageName) != "it";

    public static CultureInfo Culture => English ? EnCulture : ItCulture;

    /// <summary>Picks the Italian or English text.</summary>
    public static string S(string it, string en) => English ? en : it;
}
