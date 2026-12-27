using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Pomp.VSCode.Prompt;

// dotnet run --project tests/Pomp.VSCode.Prompt.Tests — the native windows in this process, without keyboard or mouse input.
internal static class Program
{
    private const string Reviewer = "agent\nreviewer";

    [STAThread]
    private static void Main()
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        Routing();
        Failure();
        Keys();
        NoAgents();
        Comparison();
        ComparisonLimits();
        Menu();
        app.Shutdown();
        Console.WriteLine("PASS: question window routing, failures, IME Enter, cancel and the current conversation; Live comparison; menu.");
    }

    private static CompareRequest Change(string before, string after, bool enabled = true) => new CompareRequest
    {
        Title = "POMP", Above = "one\r\n  two\r\n", Below = "three\r\n", Omitted = "… {0}줄 더 있음", LineHeight = 19, FontFamily = "Consolas, 'Courier New', monospace",
        Before = new CompareSide { Title = "이전", Text = before, Empty = "(없던 내용)" }, After = new CompareSide { Title = "이후", Text = after, Empty = "(삭제됨)" },
        Revert = new CompareRevert { Label = "원복", Tip = "tip", Enabled = enabled },
    };

    private static (Window Window, Func<bool> Closed) Open(Window window)
    {
        var closed = false;
        window.Closed += (_, __) => closed = true;
        window.Show();
        Settle();
        return (window, () => closed);
    }

    /// <summary>The rows of a comparison side: its text, "+" in front of a highlighted one.</summary>
    private static string[] Rows(Window window, int side) => ((StackPanel)Find<ScrollViewer>(window).ElementAt(side).Content).Children.Cast<TextBlock>()
        .Select(row => (row.Background == Brushes.Transparent ? "" : "+") + row.Text).ToArray();

    private static void Press(Window window, Key key)
    {
        window.RaiseEvent(new KeyEventArgs(Keyboard.PrimaryDevice, PresentationSource.FromVisual(window), 0, key) { RoutedEvent = Keyboard.PreviewKeyDownEvent });
        Settle();
    }

    private static void Comparison()
    {
        var reverted = 0;
        ComparisonWindow Compare(CompareRequest request) => new ComparisonWindow(request, PromptAnchor.Capture(0, caret: false), () => reverted++);
        var (added, addedClosed) = Open(Compare(Change("", "new\r\nlines\r\n")));
        Check(Rows(added, 0).SequenceEqual(new[] { "one", "  two", "+(없던 내용)", "three" }), "An addition has no placeholder between its surroundings.");
        Check(Rows(added, 1).SequenceEqual(new[] { "one", "  two", "+new", "+lines", "three" }), "The added lines are not highlighted in place.");
        Find<Button>(added).Single().RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Settle();
        Check(reverted == 1 && addedClosed(), "Revert did not answer and close.");

        var request = Change("old\r\n", "", enabled: false);
        request.Above = request.Below = "";
        request.Horizontal = true;
        var (deleted, deletedClosed) = Open(Compare(request));
        Check(Rows(deleted, 0).SequenceEqual(new[] { "+old" }) && Rows(deleted, 1).SequenceEqual(new[] { "+(삭제됨)" }), "A deletion shows no placeholder.");
        var sides = Find<ScrollViewer>(deleted).ToArray();
        Check(Math.Abs(sides[0].ActualWidth - sides[1].ActualWidth) < 1 && sides[1].TranslatePoint(default, sides[0]).X > sides[0].ActualWidth, "The sides are not equal columns.");
        Check(!Find<Button>(deleted).Single().IsEnabled, "A conflict can be reverted.");
        Press(deleted, Key.Escape);
        Check(deletedClosed() && reverted == 1, "Esc did not close the comparison.");

        var (left, leftClosed) = Open(Compare(Change("a", "b")));
        typeof(Window).GetMethod("OnDeactivated", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(left, new object[] { EventArgs.Empty });
        Settle();
        Check(leftClosed(), "The comparison stayed open after another window became active.");
    }

    private static void ComparisonLimits()
    {
        var text = string.Concat(Enumerable.Range(1, 250).Select(line => line + "\n"));
        var (window, _) = Open(new ComparisonWindow(Change(text, new string('x', 1500)), PromptAnchor.Capture(0, caret: false), () => { }));
        var before = Rows(window, 0);
        Check(before.Length == 204 && before[201] == "+200" && before[202] == "+… 50줄 더 있음" && before[203] == "three", "A long change is not cut after 200 lines.");
        Check(Rows(window, 1)[2] == "+" + new string('x', 1000) + "…", "A long line is not cut after 1000 characters.");
        Check(window.ActualWidth <= 750 && Find<ScrollViewer>(window).All(side => side.ActualHeight <= 240), "The comparison exceeds its size limits.");
        window.Close();
    }

    private static void Menu()
    {
        string? chosen = null;
        MenuWindow Show(params MenuEntry[] items) => new MenuWindow(new MenuRequest { Items = items.ToList() }, PromptAnchor.Capture(0, caret: false), id => chosen = id);
        MenuEntry[] items = { new MenuEntry { Id = "none", Label = "None", Enabled = false }, new MenuEntry { Id = "a", Label = "A" }, new MenuEntry { Id = "b", Label = "B" } };
        var (menu, closed) = Open(Show(items));
        Press(menu, Key.Enter);
        Check(chosen == null && !closed(), "Enter without a highlighted item chose one.");
        Press(menu, Key.Down);
        Press(menu, Key.Up);
        Press(menu, Key.Down);
        Press(menu, Key.Enter);
        Check(chosen == "a" && closed(), "The arrows did not skip the disabled item or wrap around.");

        chosen = null;
        (menu, closed) = Open(Show(items));
        void Click(int index) => Find<ListBoxItem>(menu).ElementAt(index).RaiseEvent(
            new MouseButtonEventArgs(Mouse.PrimaryDevice, 0, MouseButton.Left) { RoutedEvent = UIElement.PreviewMouseLeftButtonUpEvent });
        Click(0);
        Check(chosen == null && !closed(), "A disabled item was chosen.");
        Click(2);
        Settle();
        Check(chosen == "b" && closed(), "A click did not choose the item.");

        chosen = null;
        (menu, closed) = Open(Show(Enumerable.Range(0, 200).Select(i => new MenuEntry { Id = i.ToString(), Label = "Item " + i }).ToArray()));
        Check(menu.ActualHeight <= SystemParameters.WorkArea.Height, "A long menu is higher than the screen.");
        Press(menu, Key.End);
        Check(Find<ListBoxItem>(menu).Any(item => item.IsSelected && item.IsVisible), "The last item did not scroll into view.");
        Press(menu, Key.Escape);
        Check(chosen == null && closed(), "Esc did not close the menu.");
    }

    private static PromptCatalog Catalog() => new PromptCatalog
    {
        Agents = { new PromptAgent { Kind = "agent", Id = "reviewer", Title = "Reviewer" }, new PromptAgent { Kind = "team", Id = "studio", Title = "Studio" } },
        ActiveAgentKey = Reviewer, ActiveSessionId = "original",
        SessionsByAgentKey =
        {
            [Reviewer] = new List<PromptSession>
            {
                new PromptSession { SessionId = "earlier", Title = "Earlier", IsOpen = true },
                new PromptSession { SessionId = "original", Title = "Original", IsCurrent = true, IsOpen = true },
                new PromptSession { Title = "New", IsNew = true },
            },
            ["team\nstudio"] = new List<PromptSession> { new PromptSession { Title = "New", IsNew = true } },
        },
    };

    private sealed class Prompt
    {
        public readonly List<PromptAnswer> Answers = new List<PromptAnswer>();
        public readonly QuestionWindow Window;
        public readonly TextBox Input;
        public readonly ComboBox[] Choices;
        public readonly Button[] Buttons;
        public bool Closed;

        public Prompt(PromptCatalog catalog)
        {
            var request = new PromptRequest { Catalog = catalog, Labels = new PromptLabels { Title = "Ask POMP", Ask = "Ask", Draft = "Draft", Cancel = "Cancel" } };
            request.Colors["focus"] = "#0078d4";
            Window = new QuestionWindow(request, PromptAnchor.Capture(0, caret: false), Answers.Add);
            Window.Closed += (_, __) => Closed = true;
            Window.Show();
            Settle();
            Input = Find<TextBox>(Window).Single();
            Choices = Find<ComboBox>(Window).ToArray();
            Buttons = Find<Button>(Window).ToArray();
        }

        public string Title => ((TextBlock)((Panel)Window.Content).Children[0]).Text;

        public void Press(int button) { Buttons[button].RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent)); Settle(); }

        public void Key(Key key, bool composing = false)
        {
            Keyboard.Focus(Input);
            var args = new KeyEventArgs(Keyboard.PrimaryDevice, PresentationSource.FromVisual(Input), 0, key) { RoutedEvent = Keyboard.PreviewKeyDownEvent };
            // What WPF does with a key the IME has taken.
            if (composing) typeof(KeyEventArgs).GetMethod("MarkImeProcessed", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(args, null);
            Input.RaiseEvent(args);
            Settle();
        }
    }

    private static void Settle() => Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.ApplicationIdle);

    private static IEnumerable<T> Find<T>(DependencyObject root) where T : DependencyObject
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if (child is T match) yield return match;
            foreach (var nested in Find<T>(child)) yield return nested;
        }
    }

    private static void Check(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
    }

    private static void Routing()
    {
        var prompt = new Prompt(Catalog());
        Check(((PromptSession)prompt.Choices[1].SelectedItem).SessionId == "original", "The active conversation was not selected.");
        var area = SystemParameters.WorkArea;
        Check(prompt.Window.ActualWidth > 420 && prompt.Window.ActualWidth < area.Width, "The window has no usable width.");
        prompt.Input.Text = "   ";
        prompt.Press(0);
        Check(prompt.Answers.Count == 0, "An empty question was sent.");
        prompt.Input.Text = " 이 코드는? ";
        prompt.Press(0);
        var first = prompt.Answers.Single();
        Check(first is { action: "send", text: "이 코드는?", partnerKind: "agent", partnerId: "reviewer", sessionId: "original", startNew: false }, "Wrong recipient of the question.");
        prompt.Window.Update(new PromptUpdate { Type = "close" });
        Check(prompt.Closed, "An accepted question kept its window.");

        prompt = new Prompt(Catalog());
        prompt.Choices[0].SelectedIndex = 1;
        prompt.Input.Text = "검토";
        prompt.Press(1);
        Check(prompt.Answers.Single() is { action: "draft", partnerKind: "team", partnerId: "studio", sessionId: null, startNew: true }, "Another agent kept the first one's conversation.");
        prompt.Window.Close();
    }

    private static void Failure()
    {
        var prompt = new Prompt(Catalog());
        prompt.Input.Text = "질문";
        prompt.Press(0);
        prompt.Press(1);
        Check(prompt.Answers.Count == 1 && !prompt.Buttons[1].IsEnabled && prompt.Buttons[2].IsEnabled, "A pending question was sent again or could not be cancelled.");
        prompt.Window.Update(new PromptUpdate { Type = "error", Message = "대화가 바뀌었습니다." });
        Check(prompt.Title == "대화가 바뀌었습니다." && prompt.Input.Text == "질문" && prompt.Buttons[0].IsEnabled && !prompt.Closed, "A failure lost the question or stayed hidden.");
        prompt.Press(0);
        Check(prompt.Answers.Count == 2 && prompt.Title == "Ask POMP", "The question could not be sent again.");
        prompt.Press(2);
        Check(prompt.Closed && prompt.Answers.Count == 2, "Cancel did not close the window.");
    }

    private static void Keys()
    {
        var prompt = new Prompt(Catalog());
        prompt.Input.Text = "한";
        prompt.Key(Key.Enter, composing: true);
        Check(prompt.Answers.Count == 0, "Enter that commits a Korean syllable sent the question.");
        prompt.Key(Key.Enter);
        Check(prompt.Answers.Single().text == "한", "Enter did not send the question.");
        prompt.Window.Close();
    }

    private static void NoAgents()
    {
        var prompt = new Prompt(new PromptCatalog());
        Check(prompt.Choices.All(choice => !choice.IsVisible), "Empty lists are visible.");
        prompt.Input.Text = "질문";
        prompt.Press(0);
        Check(prompt.Answers.Single() is { partnerKind: null, partnerId: null, sessionId: null, startNew: false }, "A recipient was invented.");
        prompt.Window.Close();
    }
}
