using Newtonsoft.Json.Linq;
using Pomp.Hosting;
using Pomp.Tools;

namespace Pomp.VSCode.Host.Hosting;

internal sealed partial class WorkspaceSession
{
    /// <summary>The type and member declarations of an editor text, by UTF-16 offsets; none when no scanner reads the file.</summary>
    private object Declarations(JObject args)
    {
        var path = _rpc.Resolve(Required(args, "filePath"));
        var language = Required(args, "languageId");
        var text = args.Value<string>("text") ?? "";
        if (text.Length > MaxCaptionDocument) throw new ArgumentException(PompLanguage.Pick("인라인 요청의 입력 한도를 초과했어요.", "Inline request exceeds the engine's field limits."));
        // VS Code opens a file of a language it has no extension for as plain text. Then the file name decides, as in Visual Studio.
        var found = SourceDeclarations.Find(path, text, language == "plaintext" ? null : language);
        return new { declarations = found?.Select(d => new { d.Name, d.IsType, d.Start, d.Length }) };
    }
}
