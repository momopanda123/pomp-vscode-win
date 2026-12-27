using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;

namespace Pomp.VSCode.Prompt
{
    /// <summary>
    /// <c>Pomp.VSCode.Prompt.exe &lt;VS Code process id&gt; caret|pointer [compare|menu]</c>: one window, driven by JSON lines.
    /// The first input line is its request: a <see cref="CompareRequest"/>, a <see cref="MenuRequest"/> or, without a mode, the
    /// question's <see cref="PromptRequest"/>. A question also takes <see cref="PromptUpdate"/> lines and answers with
    /// <see cref="PromptAnswer"/> lines; the comparison answers <c>{"action":"revert"}</c>, the menu <c>{"id":…}</c>.
    /// Closing the window ends the process, and the end of the input (VS Code is gone) closes the window.
    /// </summary>
    internal static class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        [STAThread]
        private static void Main(string[] args)
        {
            // Before anything else: VS Code may move its focus while it collects the conversations.
            var anchor = PromptAnchor.Capture(int.Parse(args[0]), caret: args[1] == "caret");
            var utf8 = new UTF8Encoding(false);
            var input = new StreamReader(Console.OpenStandardInput(), utf8);
            var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true };
            var first = input.ReadLine();
            if (first == null) return;

            void Answer(object answer) => output.WriteLine(Json.Serialize(answer));
            var app = new Application();
            var question = args.Length > 2 ? null : new QuestionWindow(Json.Deserialize<PromptRequest>(first), anchor, Answer);
            var window = question ?? (args[2] == "menu"
                ? new MenuWindow(Json.Deserialize<MenuRequest>(first), anchor, id => Answer(new { id }))
                : new ComparisonWindow(Json.Deserialize<CompareRequest>(first), anchor, () => Answer(new { action = "revert" })) as Window);
            var reader = new Thread(() =>
            {
                while (input.ReadLine() is string line)
                {
                    var update = Json.Deserialize<PromptUpdate>(line);
                    app.Dispatcher.BeginInvoke(new Action(() => question?.Update(update)));
                }
                app.Dispatcher.BeginInvoke(new Action(window.Close));
            }) { IsBackground = true };
            reader.Start();
            app.Run(window);
        }
    }

    internal sealed class PromptAgent
    {
        public string Kind { get; set; } = "";
        public string Id { get; set; } = "";
        public string Title { get; set; } = "";
        internal string Key => Kind + "\n" + Id;
    }

    internal sealed class PromptSession
    {
        public string? SessionId { get; set; }
        public string Title { get; set; } = "";
        public bool IsNew { get; set; }
        public bool IsCurrent { get; set; }
        public bool IsOpen { get; set; }
    }

    internal sealed class PromptCatalog
    {
        public List<PromptAgent> Agents { get; set; } = new List<PromptAgent>();
        public Dictionary<string, List<PromptSession>> SessionsByAgentKey { get; set; } = new Dictionary<string, List<PromptSession>>();
        public string? ActiveAgentKey { get; set; }
        public string? ActiveSessionId { get; set; }
    }

    internal sealed class PromptLabels
    {
        public string Title { get; set; } = "";
        public string Agent { get; set; } = "";
        public string Session { get; set; } = "";
        public string Ask { get; set; } = "";
        public string Draft { get; set; } = "";
        public string Cancel { get; set; } = "";
    }

    internal sealed class PromptRequest
    {
        public PromptLabels Labels { get; set; } = new PromptLabels();
        /// <summary><c>#rrggbb</c> by role, from the current VS Code theme. A missing role uses the Windows color.</summary>
        public Dictionary<string, string> Colors { get; set; } = new Dictionary<string, string>();
        public PromptCatalog Catalog { get; set; } = new PromptCatalog();
    }

    /// <summary><c>error</c>: the question was not taken, the window stays; <c>activate</c>: the command ran again; <c>close</c>: done.</summary>
    internal sealed class PromptUpdate
    {
        public string Type { get; set; } = "";
        public string? Message { get; set; }
    }

    internal sealed class PromptAnswer
    {
        public string action { get; set; } = "";
        public string text { get; set; } = "";
        public string? partnerKind { get; set; }
        public string? partnerId { get; set; }
        public string? sessionId { get; set; }
        public bool startNew { get; set; }
    }
}
