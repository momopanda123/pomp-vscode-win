using System.Text;
using Newtonsoft.Json.Linq;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

internal sealed partial class WorkspaceSession
{
    private async Task<object> PasteFilesAsync(CancellationToken token)
    {
        var (paths, png) = await ClipboardFiles.ReadAsync(token);
        return new { files = await ComposerFiles.ResolveAsync(_environment, paths, png, token) };
    }

    /// <summary><c>paths</c> when the drag named the files, else <c>files</c> with their contents.</summary>
    private async Task<object> DropFilesAsync(JObject args, CancellationToken token)
    {
        IReadOnlyList<string> paths = args["paths"]?.ToObject<string[]>()
            ?? await DroppedFiles.LocateAsync(_rpc, args["files"]?.ToObject<DroppedFile[]>() ?? throw JsonRpcException.Invalid("Expected paths or files."), token);
        return new { files = await ComposerFiles.ResolveAsync(_environment, paths, null, token) };
    }

    private ChatDropTarget? _drops;

    /// <summary>Where the chat page is on the screen, for the files dragged onto it; without <c>area</c> it is hidden.</summary>
    private object PlaceChat(JObject args)
    {
        if (args["area"] is not JObject area) { _drops?.Hide(); return new { }; }
        double Number(string name) => area[name]?.Type is JTokenType.Integer or JTokenType.Float && double.IsFinite(area.Value<double>(name))
            ? area.Value<double>(name) : throw JsonRpcException.Invalid("Expected " + name + ".");
        double width = Number("width"), height = Number("height"), scale = Number("scale");
        if (args["processId"]?.Type != JTokenType.Integer || width <= 0 || height <= 0 || scale <= 0) throw JsonRpcException.Invalid("Expected processId and the size of the page.");
        _drops ??= new((paths, x, y) => _rpc.Notify("ui/dropPaths", new { paths, x, y }));
        var insets = _drops.Place(args.Value<int>("processId"), width, height, scale,
            area["windowX"] == null ? null : (Number("windowX"), Number("windowY"), Number("pageX"), Number("pageY")),
            args["insets"]?.ToObject<ChatInsets>() ?? new(null, null, 8, 36));
        return new { insets };
    }

    /// <summary>One drawing of a preview tab. The file is checked again each time: it may have grown, moved behind a link or left the workspace.</summary>
    private async Task<object> PreviewFileAsync(JObject args, CancellationToken token)
    {
        var file = FilePreview.Resolve(_rpc.Root, Required(args, "path"));
        try
        {
            var root = Path.GetExtension(file).Equals(".svg", StringComparison.OrdinalIgnoreCase) ? "svg" : "html";
            var text = Encoding.UTF8.GetString(await File.ReadAllBytesAsync(file, token));
            return new { type = root, text = FilePreview.WithTheme(text, root, Required(args, "theme")) };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            throw new InvalidOperationException(PompLanguage.Pick("파일을 읽을 수 없어요.", "The file cannot be read."), ex);
        }
    }
}
