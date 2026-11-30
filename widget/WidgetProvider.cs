using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Microsoft.Windows.Widgets;
using Microsoft.Windows.Widgets.Providers;

namespace CalendaWin.Widget;

[ComVisible(true)]
[Guid("6F3B2C1D-8A4E-4B7F-9C2D-5E1A7B3C9D42")] // must match the CLSID in AppxManifest.xml
internal sealed class WidgetProvider : IWidgetProvider, IWidgetProvider2
{
    public static readonly ManualResetEvent NoWidgetsLeft = new(false);
    public static WidgetProvider Instance { get; } = new();

    private sealed class WidgetState
    {
        public required string Id { get; init; }
        public WidgetSize Size { get; set; }
        public bool IsActive { get; set; }
        public bool Customizing { get; set; }
        public string? SettingsError { get; set; }
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, WidgetState> _widgets = new();
    private readonly Timer _timer;

    private WidgetProvider()
    {
        // Widgets created in an earlier run of this process
        try
        {
            // Returns null (not an empty array) when no widget exists yet
            foreach (var info in WidgetManager.GetDefault().GetWidgetInfos() ?? Array.Empty<WidgetInfo>())
            {
                var ctx = info.WidgetContext;
                _widgets[ctx.Id] = new WidgetState { Id = ctx.Id, Size = ctx.Size, IsActive = ctx.IsActive };
            }
        }
        catch (Exception ex)
        {
            Log.Write($"GetWidgetInfos failed: {ex.Message}");
        }

        // Every minute: refresh countdowns; every 10 minutes (inside RefreshAsync): download calendars
        _timer = new Timer(_ => Tick(), null, TimeSpan.Zero, TimeSpan.FromMinutes(1));
    }

    // ---------- IWidgetProvider ----------

    public void CreateWidget(WidgetContext widgetContext)
    {
        Log.Write($"CreateWidget {widgetContext.Id} {widgetContext.Size}");
        lock (_gate)
        {
            _widgets[widgetContext.Id] = new WidgetState
            {
                Id = widgetContext.Id,
                Size = widgetContext.Size,
                IsActive = widgetContext.IsActive,
            };
        }
        Push(widgetContext.Id);
        _ = RefreshAndPushAsync(force: false);
    }

    public void DeleteWidget(string widgetId, string customState)
    {
        Log.Write($"DeleteWidget {widgetId}");
        bool empty;
        lock (_gate)
        {
            _widgets.Remove(widgetId);
            empty = _widgets.Count == 0;
        }
        if (empty) NoWidgetsLeft.Set();
    }

    public void OnActionInvoked(WidgetActionInvokedArgs actionInvokedArgs)
    {
        var id = actionInvokedArgs.WidgetContext.Id;
        var verb = actionInvokedArgs.Verb;
        Log.Write($"Action {verb} on {id}");

        switch (verb)
        {
            case "refresh":
                _ = RefreshAndPushAsync(force: true);
                break;

            case "customize":
                SetCustomizing(id, true);
                Push(id);
                break;

            case "cancel":
                SetCustomizing(id, false);
                Push(id);
                break;

            case "save":
                var raw = ReadInput(actionInvokedArgs.Data, "urls");
                var lines = raw.Split(new[] { '\n', '\r', ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
                var valid = lines.Select(CalendarService.Normalize).Where(u => u != "").ToList();
                // Never log the addresses themselves: they are secret links
                Log.Write($"Save: {lines.Length} lines, {valid.Count} valid");
                if (valid.Count == 0)
                {
                    SetSettingsError(id, lines.Length == 0
                        ? L10n.S("Incolla almeno un indirizzo iCal.", "Paste at least one iCal address.")
                        : L10n.S("Indirizzo non valido: deve iniziare con https://", "Invalid address: it must start with https://"));
                    Push(id);
                    break;
                }
                CalendarService.SaveUrls(valid);
                SetCustomizing(id, false);
                PushAll();
                _ = RefreshAndPushAsync(force: true);
                break;
        }
    }

    public void OnWidgetContextChanged(WidgetContextChangedArgs contextChangedArgs)
    {
        var ctx = contextChangedArgs.WidgetContext;
        lock (_gate)
        {
            if (_widgets.TryGetValue(ctx.Id, out var w)) w.Size = ctx.Size;
        }
        Push(ctx.Id);
    }

    public void Activate(WidgetContext widgetContext)
    {
        lock (_gate)
        {
            if (_widgets.TryGetValue(widgetContext.Id, out var w))
            {
                w.IsActive = true;
                w.Size = widgetContext.Size;
            }
            else
            {
                _widgets[widgetContext.Id] = new WidgetState { Id = widgetContext.Id, Size = widgetContext.Size, IsActive = true };
            }
        }
        Push(widgetContext.Id);
        _ = RefreshAndPushAsync(force: false);
    }

    public void Deactivate(string widgetId)
    {
        lock (_gate)
        {
            if (_widgets.TryGetValue(widgetId, out var w)) w.IsActive = false;
        }
    }

    // ---------- IWidgetProvider2: "Personalizza widget" ----------

    public void OnCustomizationRequested(WidgetCustomizationRequestedArgs customizationRequestedArgs)
    {
        var id = customizationRequestedArgs.WidgetContext.Id;
        SetCustomizing(id, true);
        Push(id);
    }

    // ---------- updates ----------

    private void Tick()
    {
        try
        {
            if (CalendarService.IsStale) _ = RefreshAndPushAsync(force: false);
            else PushAll(activeOnly: true);
        }
        catch (Exception ex)
        {
            Log.Write($"Tick failed: {ex}");
        }
    }

    private async Task RefreshAndPushAsync(bool force)
    {
        try
        {
            if (await CalendarService.RefreshAsync(force)) PushAll();
        }
        catch (Exception ex)
        {
            Log.Write($"Refresh failed: {ex}");
        }
    }

    private void SetCustomizing(string id, bool value)
    {
        lock (_gate)
        {
            if (_widgets.TryGetValue(id, out var w))
            {
                w.Customizing = value;
                w.SettingsError = null;
            }
        }
    }

    private void SetSettingsError(string id, string message)
    {
        lock (_gate)
        {
            if (_widgets.TryGetValue(id, out var w))
            {
                w.Customizing = true;
                w.SettingsError = message;
            }
        }
    }

    /// <summary>Finds an input value in the action data, wherever the host nests it.</summary>
    private static string ReadInput(string data, string inputId)
    {
        try
        {
            var root = JsonNode.Parse(string.IsNullOrEmpty(data) ? "{}" : data);
            Log.Write($"Action data shape: {Describe(root)}");
            return Find(root, inputId) ?? "";
        }
        catch (Exception ex)
        {
            Log.Write($"Bad action data: {ex.Message}");
            return "";
        }

        static string? Find(JsonNode? node, string key)
        {
            switch (node)
            {
                case JsonObject obj:
                    if (obj.TryGetPropertyValue(key, out var v) && v is JsonValue jv && jv.TryGetValue<string>(out var s)) return s;
                    foreach (var (_, child) in obj)
                    {
                        if (Find(child, key) is { } found) return found;
                    }
                    break;
                case JsonValue val when val.TryGetValue<string>(out var str) && str.TrimStart().StartsWith('{'):
                    // some hosts send the inputs as a JSON string
                    return Find(JsonNode.Parse(str), key);
            }
            return null;
        }

        // Keys and value lengths only: values may be secret links
        static string Describe(JsonNode? node) => node switch
        {
            JsonObject obj => "{" + string.Join(", ", obj.Select(p => $"{p.Key}: {Describe(p.Value)}")) + "}",
            JsonArray arr => $"[{arr.Count}]",
            JsonValue val when val.TryGetValue<string>(out var s) => $"string({s.Length})",
            null => "null",
            _ => "value",
        };
    }

    private void PushAll(bool activeOnly = false)
    {
        List<string> ids;
        lock (_gate)
        {
            ids = _widgets.Values.Where(w => !activeOnly || w.IsActive).Select(w => w.Id).ToList();
        }
        foreach (var id in ids) Push(id);
    }

    private void Push(string id)
    {
        WidgetState? w;
        lock (_gate)
        {
            _widgets.TryGetValue(id, out w);
        }
        if (w is null) return;

        try
        {
            var urls = CalendarService.GetUrls();
            string template;
            if (w.Customizing)
            {
                template = Cards.Settings(urls, w.SettingsError);
            }
            else if (urls.Count == 0 && !CalendarService.HasDesktopEvents)
            {
                // Nothing to show yet: point to the desktop app (Google sign-in) or the iCal form
                template = Cards.NotConfigured();
            }
            else
            {
                template = Cards.Agenda(w.Size, CalendarService.Events, DateTime.Now, CalendarService.UpdatedAt, CalendarService.Error);
            }

            WidgetManager.GetDefault().UpdateWidget(new WidgetUpdateRequestOptions(id)
            {
                Template = template,
                Data = "{}",
            });
        }
        catch (Exception ex)
        {
            Log.Write($"Update of {id} failed: {ex}");
        }
    }
}
