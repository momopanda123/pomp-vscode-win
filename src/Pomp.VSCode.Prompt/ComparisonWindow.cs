using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media;

namespace Pomp.VSCode.Prompt
{
    internal sealed class CompareSide
    {
        public string Title { get; set; } = "";
        public string Text { get; set; } = "";
        /// <summary>Shown where this side has no text.</summary>
        public string Empty { get; set; } = "";
        public string Name { get; set; } = "";
    }

    internal sealed class CompareRevert
    {
        public string Label { get; set; } = "";
        public string Name { get; set; } = "";
        public string Tip { get; set; } = "";
        public bool Enabled { get; set; }
    }

    internal sealed class CompareRequest
    {
        public string Title { get; set; } = "";
        public bool Horizontal { get; set; }
        /// <summary>The unchanged code around the change; empty for a conflict.</summary>
        public string Above { get; set; } = "";
        public string Below { get; set; } = "";
        public CompareSide Before { get; set; } = new CompareSide();
        public CompareSide After { get; set; } = new CompareSide();
        /// <summary>Says how many lines ({0}) are left out.</summary>
        public string Omitted { get; set; } = "";
        public CompareRevert Revert { get; set; } = new CompareRevert();
        /// <summary>A CSS font list.</summary>
        public string FontFamily { get; set; } = "";
        public double FontSize { get; set; } = 14;
        public double LineHeight { get; set; }
        public Dictionary<string, string> Colors { get; set; } = new Dictionary<string, string>();
    }

    /// <summary>
    /// One Live change before and after, the counterpart of the popup of <c>LiveEditFeature</c> in Visual Studio. Each side is its own
    /// framed box with a colored title bar, so the two never read as one block of code. The code scrolls inside its box.
    /// </summary>
    internal sealed class ComparisonWindow : PopupWindow
    {
        private static readonly Brush Green = Frozen(Color.FromArgb(44, 40, 180, 80));
        private static readonly Brush GreenForeground = Frozen(Color.FromRgb(40, 180, 80));
        private static readonly Brush Red = Frozen(Color.FromRgb(190, 55, 55));
        private static readonly Brush RedBackground = Frozen(Color.FromArgb(40, 220, 65, 65));

        /// <summary>The widest a side of the side-by-side comparison gets; longer lines scroll inside it.</summary>
        private const double MaxSideWidth = 600;

        /// <summary>The most lines of a change one side shows, and the most characters of one line; the rest is said, not shown.</summary>
        private const int MaxComparedLines = 200, MaxLineChars = 1000;

        private readonly CompareRequest request;
        private readonly FontFamily codeFont;

        public ComparisonWindow(CompareRequest request, PromptAnchor anchor, Action revert) : base(request.Colors, anchor)
        {
            this.request = request;
            var fonts = request.FontFamily.Replace("'", "").Replace("\"", "").Trim();
            codeFont = new FontFamily(fonts.Length == 0 ? "Consolas" : fonts);
            Title = request.Title;
            Background = Themed("editorBackground", ((SolidColorBrush)Background).Color);
            Foreground = BorderBrush = Themed("editorForeground", ((SolidColorBrush)Foreground).Color);

            var stack = new StackPanel();
            stack.Children.Add(new TextBlock { Text = Title, Margin = new Thickness(6), TextTrimming = TextTrimming.CharacterEllipsis });
            // Both sides in the same frame of surrounding lines, so an addition (nothing before) or a deletion (nothing after) reads as
            // a comparison too.
            var before = Section(request.Before, Red, RedBackground, Red);
            var after = Section(request.After, GreenForeground, Green, Foreground);
            if (request.Horizontal)
            {
                // Both sides one width, the wider side's natural width, capped so that a long line scrolls inside its box.
                var grid = new Grid { Margin = new Thickness(6, 0, 6, 0) };
                Grid.SetIsSharedSizeScope(grid, true);
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto, SharedSizeGroup = "Side" });
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto, SharedSizeGroup = "Side" });
                before.MaxWidth = after.MaxWidth = MaxSideWidth;
                Grid.SetColumn(after, 2);
                grid.Children.Add(before);
                grid.Children.Add(after);
                stack.Children.Add(grid);
            }
            else
            {
                before.Margin = new Thickness(6, 0, 6, 0);
                after.Margin = new Thickness(6, 8, 6, 0);
                stack.Children.Add(before);
                stack.Children.Add(after);
            }
            MaxWidth = request.Horizontal ? 2 * MaxSideWidth + 40 : 750;

            var button = new Button
            {
                Content = request.Revert.Label, Style = ButtonStyle(new Thickness(8, 1, 8, 1)), Margin = new Thickness(6),
                HorizontalAlignment = HorizontalAlignment.Left, IsEnabled = request.Revert.Enabled, ToolTip = request.Revert.Tip,
            };
            AutomationProperties.SetName(button, request.Revert.Name);
            ToolTipService.SetShowOnDisabled(button, true);
            button.Click += (_, __) =>
            {
                revert();
                Close();
            };
            stack.Children.Add(button);
            Content = stack;
        }

        /// <summary>The pointer is somewhere on the change's mark: the window opens below that line.</summary>
        protected override double Gap => Math.Max(4, request.LineHeight / 2);

        /// <summary>
        /// One side: a title bar in its color, then the surrounding lines as they are, the changed lines highlighted and a placeholder
        /// line where this side has no text. A change can be most of a file and a line thousands of characters: every row is laid out
        /// when the window opens, so only the first <see cref="MaxComparedLines"/> changed lines are rows.
        /// </summary>
        private FrameworkElement Section(CompareSide side, Brush accent, Brush background, Brush changedForeground)
        {
            var rows = new StackPanel { Margin = new Thickness(0, 2, 0, 2) };
            void Row(string value, Brush foreground, Brush fill, bool italic = false) => rows.Children.Add(new TextBlock
            {
                Text = value.Length == 0 ? " " : value.Length > MaxLineChars ? value.Substring(0, MaxLineChars) + "…" : value,
                Foreground = foreground, Background = fill, FontFamily = codeFont, FontSize = request.FontSize,
                FontStyle = italic ? FontStyles.Italic : FontStyles.Normal, TextWrapping = TextWrapping.NoWrap, Padding = new Thickness(6, 0, 6, 0),
            });
            var changed = side.Text;
            var omitted = 0;
            var cut = LineStart(changed, MaxComparedLines);
            if (cut < changed.Length)
            {
                for (var at = cut; at < changed.Length; at = LineStart(changed, 1, at)) omitted++;
                changed = changed.Substring(0, cut);
            }
            int from = request.Above.Length, to = from + changed.Length;
            // What stands for text that is not there: nothing on this side, or the lines beyond the limit.
            string? note = changed.Length == 0 ? side.Empty : omitted > 0 ? string.Format(request.Omitted, omitted) : null;
            foreach (var (text, start, next) in SplitLines(request.Above + changed + request.Below))
            {
                if (note != null && start >= to)
                {
                    Row(note, changedForeground, background, italic: true);
                    note = null;
                }
                var isChanged = changed.Length > 0 && start < to && from < next;
                Row(text, isChanged ? changedForeground : Foreground, isChanged ? background : Brushes.Transparent);
            }
            if (note != null) Row(note, changedForeground, background, italic: true);

            var scroll = new ScrollViewer
            {
                Content = rows, MaxHeight = 240, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            };
            // Highlighted rows span the whole box even when every line is short.
            rows.SetBinding(MinWidthProperty, new Binding(nameof(ScrollViewer.ViewportWidth)) { Source = scroll });
            AutomationProperties.SetName(scroll, side.Name);
            var title = new Border
            {
                Background = background, BorderBrush = accent, BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(6, 2, 6, 2),
                Child = new TextBlock { Text = side.Title, Foreground = accent, FontWeight = FontWeights.Bold },
            };
            var body = new DockPanel();
            DockPanel.SetDock(title, Dock.Top);
            body.Children.Add(title);
            body.Children.Add(scroll);
            return new Border { BorderBrush = accent, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(2), Child = body };
        }

        private static readonly char[] LineBreaks = { '\r', '\n' };

        /// <summary>Where the line <paramref name="lines"/> lines after the one at <paramref name="start"/> begins, or the end of the text.</summary>
        private static int LineStart(string text, int lines, int start = 0)
        {
            for (; lines > 0 && start < text.Length; lines--)
            {
                var end = text.IndexOfAny(LineBreaks, start);
                if (end < 0) return text.Length;
                start = end + (text[end] == '\r' && end + 1 < text.Length && text[end + 1] == '\n' ? 2 : 1);
            }
            return start;
        }

        /// <summary>The lines of a text with where each starts and where the next one starts. A final line break opens no empty line of its own.</summary>
        private static IEnumerable<(string Text, int Start, int Next)> SplitLines(string text)
        {
            for (var start = 0; start < text.Length;)
            {
                var next = LineStart(text, 1, start);
                yield return (text.Substring(start, next - start).TrimEnd(LineBreaks), start, next);
                start = next;
            }
        }
    }
}
