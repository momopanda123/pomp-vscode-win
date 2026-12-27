using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Data;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using ShapePath = System.Windows.Shapes.Path;

namespace Pomp.VSCode.Prompt
{
    /// <summary>
    /// The POMP question at the caret, the counterpart of <c>InlineEditPrompt</c> in Visual Studio: a small borderless window owned by
    /// the VS Code window. Enter asks in chat, Shift+Enter moves the text into the chat input, Esc cancels; Enter while an IME composes
    /// is the IME's. Its empty parts move it. It stays open until the extension has taken the question.
    /// </summary>
    internal sealed class QuestionWindow : PromptWindow
    {
        private static readonly Geometry AgentIcon = FrozenGeometry("M20,21 V19 A4,4 0 0 0 16,15 H8 A4,4 0 0 0 4,19 V21 M12,3 A4,4 0 1 0 12,11 A4,4 0 1 0 12,3");
        private static readonly Geometry TeamIcon = FrozenGeometry("M17,21 V19 A4,4 0 0 0 13,15 H5 A4,4 0 0 0 1,19 V21 M9,3 A4,4 0 1 0 9,11 A4,4 0 1 0 9,3 M23,21 V19 A4,4 0 0 0 20,15.13 M16,3.13 A4,4 0 0 1 16,10.88");

        private readonly Action<PromptAnswer> send;
        private readonly TextBlock title;
        private readonly TextBox input;
        private readonly ComboBox agents, sessions;
        private readonly Button ask, draft;
        private bool pending;

        public QuestionWindow(PromptRequest request, PromptAnchor anchor, Action<PromptAnswer> send) : base(request.Colors, anchor)
        {
            this.send = send;
            var labels = request.Labels;
            var catalog = request.Catalog;
            Title = labels.Title;

            title = new TextBlock { Text = Title, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(8, 6, 8, 0) };
            AutomationProperties.SetLiveSetting(title, AutomationLiveSetting.Assertive);
            input = new TextBox
            {
                MinWidth = 420, MaxWidth = 600, MaxLength = 2000, Margin = new Thickness(8, 6, 8, 4), Padding = new Thickness(3, 2, 3, 2),
                TextWrapping = TextWrapping.Wrap, AcceptsReturn = false, Style = InputStyle(),
            };
            AutomationProperties.SetName(input, Title);
            var comboStyle = ComboBoxStyle();
            ComboBox Choice(string name)
            {
                var box = new ComboBox { Style = comboStyle };
                AutomationProperties.SetName(box, name);
                box.SetBinding(ToolTipProperty, new Binding("SelectedItem.Title")
                    { RelativeSource = RelativeSource.Self, TargetNullValue = name, FallbackValue = name });
                TextSearch.SetTextPath(box, nameof(PromptAgent.Title));
                return box;
            }
            agents = Choice(labels.Agent);
            agents.ItemTemplate = AgentItemTemplate();
            sessions = Choice(labels.Session);
            var row = new Grid { Margin = new Thickness(8, 6, 8, 0), Background = Brushes.Transparent };
            // The input sizes the window, not the longest conversation title or an error.
            row.SetBinding(WidthProperty, new Binding(nameof(ActualWidth)) { Source = input });
            title.SetBinding(WidthProperty, new Binding(nameof(ActualWidth)) { Source = input });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(36, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(64, GridUnitType.Star) });
            Grid.SetColumn(sessions, 2);
            row.Children.Add(agents);
            row.Children.Add(sessions);

            agents.SelectionChanged += (_, __) =>
            {
                if (agents.SelectedItem is not PromptAgent agent || !catalog.SessionsByAgentKey.TryGetValue(agent.Key, out var options))
                {
                    sessions.ItemsSource = null;
                    return;
                }
                sessions.ItemsSource = options;
                sessions.SelectedItem = options.FirstOrDefault(s => !s.IsNew && s.SessionId != null && s.SessionId == catalog.ActiveSessionId)
                    ?? options.FirstOrDefault(s => s.IsCurrent && !s.IsNew)
                    ?? options.FirstOrDefault(s => s.IsOpen && !s.IsNew)
                    ?? options.FirstOrDefault();
            };
            agents.ItemsSource = catalog.Agents;
            agents.SelectedItem = catalog.Agents.FirstOrDefault(a => a.Key == catalog.ActiveAgentKey) ?? catalog.Agents.FirstOrDefault();
            // No agents: the question goes to the current conversation.
            if (catalog.Agents.Count == 0) row.Visibility = Visibility.Collapsed;
            agents.DropDownClosed += (_, __) => input.Focus();
            sessions.DropDownClosed += (_, __) => input.Focus();

            var style = ButtonStyle(new Thickness(10, 3, 10, 3));
            var buttons = new WrapPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(8, 0, 4, 8), MaxWidth = 600 };
            Button AddButton(string label, string keys, int minWidth = 96)
            {
                var button = new Button { Content = label, MinWidth = minWidth, Margin = new Thickness(0, 0, 6, 4), Style = style };
                // The key goes to screen readers only; the window shows no shortcut text.
                AutomationProperties.SetAcceleratorKey(button, keys);
                buttons.Children.Add(button);
                return button;
            }
            ask = AddButton(labels.Ask, "Enter");
            ask.Tag = "primary";
            draft = AddButton(labels.Draft, "Shift+Enter");
            var cancel = AddButton(labels.Cancel, "Esc", minWidth: 72);
            cancel.IsCancel = true;
            ask.Click += (_, __) => Choose("send");
            draft.Click += (_, __) => Choose("draft");
            cancel.Click += (_, __) => Close(); // IsCancel closes only a dialog.
            PreviewKeyDown += (_, e) =>
            {
                // Enter while an IME composes arrives as ImeProcessed and is left to the IME.
                if (e.Key != Key.Enter || Keyboard.FocusedElement != input) return;
                e.Handled = true;
                if (e.IsRepeat) return;
                switch (Keyboard.Modifiers)
                {
                    case ModifierKeys.None: Choose("send"); break;
                    case ModifierKeys.Shift: Choose("draft"); break;
                }
            };

            var panel = new StackPanel { Background = Brushes.Transparent };
            panel.Children.Add(title);
            panel.Children.Add(row);
            panel.Children.Add(input);
            panel.Children.Add(buttons);
            Content = panel;
            // A borderless window has no title bar to drag: the empty parts move it.
            MouseLeftButtonDown += (_, e) =>
            {
                if (e.OriginalSource == panel || e.OriginalSource == row || e.OriginalSource == title) DragMove();
            };
        }

        public void Update(PromptUpdate update)
        {
            if (update.Type == "close") { Close(); return; }
            if (update.Type == "error")
            {
                SetPending(false);
                title.Text = update.Message;
            }
            TakeFocus();
        }

        protected override void TakeFocus()
        {
            base.TakeFocus();
            input.Focus();
            Keyboard.Focus(input);
        }

        private void Choose(string action)
        {
            var text = input.Text.Trim();
            if (pending || text.Length == 0) { input.Focus(); return; }
            var agent = agents.SelectedItem as PromptAgent;
            var session = sessions.SelectedItem as PromptSession;
            title.Text = Title;
            SetPending(true);
            send(new PromptAnswer
            {
                action = action, text = text, partnerKind = agent?.Kind, partnerId = agent?.Id,
                sessionId = session?.SessionId, startNew = session?.IsNew == true,
            });
        }

        private void SetPending(bool value)
        {
            pending = value;
            input.IsReadOnly = value;
            agents.IsEnabled = sessions.IsEnabled = ask.IsEnabled = draft.IsEnabled = !value;
        }

        private static Geometry FrozenGeometry(string data)
        {
            var geometry = Geometry.Parse(data);
            geometry.Freeze();
            return geometry;
        }

        private static DataTemplate AgentItemTemplate()
        {
            var dock = new FrameworkElementFactory(typeof(DockPanel));
            var icon = new FrameworkElementFactory(typeof(ShapePath), "icon");
            icon.SetValue(ShapePath.DataProperty, AgentIcon);
            icon.SetBinding(System.Windows.Shapes.Shape.StrokeProperty, new Binding
            {
                Path = new PropertyPath(TextElement.ForegroundProperty), RelativeSource = RelativeSource.Self,
            });
            icon.SetValue(System.Windows.Shapes.Shape.StrokeThicknessProperty, 1.9d);
            icon.SetValue(System.Windows.Shapes.Shape.StrokeStartLineCapProperty, PenLineCap.Round);
            icon.SetValue(System.Windows.Shapes.Shape.StrokeEndLineCapProperty, PenLineCap.Round);
            icon.SetValue(System.Windows.Shapes.Shape.StrokeLineJoinProperty, PenLineJoin.Round);
            var canvas = new FrameworkElementFactory(typeof(Canvas));
            canvas.SetValue(WidthProperty, 24d);
            canvas.SetValue(HeightProperty, 24d);
            canvas.AppendChild(icon);
            var box = new FrameworkElementFactory(typeof(Viewbox));
            box.SetValue(DockPanel.DockProperty, Dock.Left);
            box.SetValue(WidthProperty, 13d);
            box.SetValue(HeightProperty, 13d);
            box.SetValue(MarginProperty, new Thickness(0, 0, 5, 0));
            box.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            box.AppendChild(canvas);
            dock.AppendChild(box);
            dock.AppendChild(TitleLabel());
            var team = new DataTrigger { Binding = new Binding(nameof(PromptAgent.Kind)), Value = "team" };
            team.Setters.Add(new Setter(ShapePath.DataProperty, TeamIcon, "icon"));
            var template = new DataTemplate { VisualTree = dock };
            template.Triggers.Add(team);
            return template;
        }

        private static FrameworkElementFactory TitleLabel()
        {
            var label = new FrameworkElementFactory(typeof(TextBlock));
            label.SetBinding(TextBlock.TextProperty, new Binding(nameof(PromptAgent.Title)));
            label.SetValue(TextBlock.TextTrimmingProperty, TextTrimming.CharacterEllipsis);
            label.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            return label;
        }

        private Style InputStyle()
        {
            var text = Themed("inputForeground", SystemColors.WindowTextColor);
            // The default template replaces the border with its own light blue on hover and focus.
            var border = new FrameworkElementFactory(typeof(Border), "border");
            border.SetValue(Border.BackgroundProperty, Themed("inputBackground", SystemColors.WindowColor));
            border.SetValue(Border.BorderBrushProperty, Themed("inputBorder", SystemColors.ActiveBorderColor));
            border.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            var host = new FrameworkElementFactory(typeof(ScrollViewer), "PART_ContentHost");
            host.SetValue(MarginProperty, new TemplateBindingExtension(Control.PaddingProperty));
            border.AppendChild(host);
            var template = new ControlTemplate(typeof(TextBox)) { VisualTree = border };
            var focused = new Trigger { Property = IsKeyboardFocusedProperty, Value = true };
            focused.Setters.Add(new Setter(Border.BorderBrushProperty, Themed("focus", SystemColors.HighlightColor), "border"));
            template.Triggers.Add(focused);
            var style = new Style(typeof(TextBox));
            style.Setters.Add(new Setter(Control.TemplateProperty, template));
            style.Setters.Add(new Setter(Control.ForegroundProperty, text));
            style.Setters.Add(new Setter(TextBoxBase.CaretBrushProperty, text));
            style.Setters.Add(new Setter(TextBoxBase.SelectionBrushProperty, Themed("focus", SystemColors.HighlightColor)));
            return style;
        }

        private Style ComboBoxStyle()
        {
            var text = Themed("inputForeground", SystemColors.WindowTextColor);
            var background = Themed("inputBackground", SystemColors.WindowColor);
            var border = Themed("inputBorder", SystemColors.ActiveBorderColor);
            var face = new FrameworkElementFactory(typeof(Border), "face");
            face.SetValue(Border.BackgroundProperty, background);
            face.SetValue(Border.BorderBrushProperty, border);
            face.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            var arrow = new FrameworkElementFactory(typeof(TextBlock));
            arrow.SetValue(TextBlock.TextProperty, "▾");
            arrow.SetValue(TextBlock.ForegroundProperty, text);
            arrow.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Right);
            arrow.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            arrow.SetValue(MarginProperty, new Thickness(0, 0, 6, 0));
            face.AppendChild(arrow);
            var button = new ControlTemplate(typeof(ToggleButton)) { VisualTree = face };
            var hover = new Trigger { Property = IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BorderBrushProperty, Themed("focus", SystemColors.HighlightColor), "face"));
            button.Triggers.Add(hover);

            var grid = new FrameworkElementFactory(typeof(Grid));
            var toggle = new FrameworkElementFactory(typeof(ToggleButton));
            toggle.SetValue(TemplateProperty, button);
            toggle.SetValue(FocusableProperty, false);
            toggle.SetValue(ButtonBase.ClickModeProperty, ClickMode.Press);
            toggle.SetBinding(ToggleButton.IsCheckedProperty, new Binding(nameof(ComboBox.IsDropDownOpen))
                { RelativeSource = RelativeSource.TemplatedParent, Mode = BindingMode.TwoWay });
            grid.AppendChild(toggle);
            var selection = new FrameworkElementFactory(typeof(ContentPresenter));
            selection.SetValue(IsHitTestVisibleProperty, false);
            selection.SetValue(ClipToBoundsProperty, true);
            selection.SetValue(MarginProperty, new Thickness(7, 4, 24, 4));
            selection.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            selection.SetValue(TextElement.ForegroundProperty, text);
            selection.SetValue(ContentPresenter.ContentProperty, new TemplateBindingExtension(ComboBox.SelectionBoxItemProperty));
            selection.SetValue(ContentPresenter.ContentTemplateProperty, new TemplateBindingExtension(ComboBox.SelectionBoxItemTemplateProperty));
            grid.AppendChild(selection);

            var popup = new FrameworkElementFactory(typeof(Popup), "PART_Popup");
            popup.SetValue(Popup.AllowsTransparencyProperty, true);
            popup.SetValue(FocusableProperty, false);
            popup.SetValue(Popup.PlacementProperty, PlacementMode.Bottom);
            popup.SetBinding(Popup.PlacementTargetProperty, new Binding { RelativeSource = RelativeSource.TemplatedParent });
            popup.SetValue(Popup.IsOpenProperty, new TemplateBindingExtension(ComboBox.IsDropDownOpenProperty));
            var list = new FrameworkElementFactory(typeof(Border));
            list.SetBinding(WidthProperty, new Binding(nameof(ActualWidth)) { RelativeSource = RelativeSource.TemplatedParent });
            list.SetValue(MaxHeightProperty, 260d);
            list.SetValue(Border.BackgroundProperty, background);
            list.SetValue(Border.BorderBrushProperty, border);
            list.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            var scroll = new FrameworkElementFactory(typeof(ScrollViewer));
            scroll.SetValue(ScrollViewer.VerticalScrollBarVisibilityProperty, ScrollBarVisibility.Auto);
            scroll.SetValue(ScrollViewer.HorizontalScrollBarVisibilityProperty, ScrollBarVisibility.Disabled);
            scroll.AppendChild(new FrameworkElementFactory(typeof(ItemsPresenter), "ItemsPresenter"));
            list.AppendChild(scroll);
            popup.AppendChild(list);
            grid.AppendChild(popup);

            var style = new Style(typeof(ComboBox));
            style.Setters.Add(new Setter(ForegroundProperty, text));
            style.Setters.Add(new Setter(TemplateProperty, new ControlTemplate(typeof(ComboBox)) { VisualTree = grid }));
            style.Setters.Add(new Setter(ItemsControl.ItemTemplateProperty, new DataTemplate { VisualTree = TitleLabel() }));
            style.Setters.Add(new Setter(ItemsControl.ItemContainerStyleProperty, ComboBoxItemStyle(text, background)));
            style.Triggers.Add(Disabled());
            return style;
        }

        private Style ComboBoxItemStyle(Brush text, Brush background)
        {
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(BackgroundProperty));
            border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(PaddingProperty));
            var content = new FrameworkElementFactory(typeof(ContentPresenter));
            content.SetValue(TextElement.ForegroundProperty, new TemplateBindingExtension(ForegroundProperty));
            border.AppendChild(content);
            var style = new Style(typeof(ComboBoxItem));
            style.Setters.Add(new Setter(TemplateProperty, new ControlTemplate(typeof(ComboBoxItem)) { VisualTree = border }));
            style.Setters.Add(new Setter(PaddingProperty, new Thickness(6, 3, 6, 3)));
            style.Setters.Add(new Setter(ForegroundProperty, text));
            style.Setters.Add(new Setter(BackgroundProperty, background));
            style.Setters.Add(new Setter(AutomationProperties.NameProperty, new Binding(nameof(PromptSession.Title))));
            style.Setters.Add(new Setter(ToolTipProperty, new Binding(nameof(PromptSession.Title))));
            var hover = new Trigger { Property = ComboBoxItem.IsHighlightedProperty, Value = true };
            hover.Setters.Add(new Setter(BackgroundProperty, Themed("listHover", SystemColors.HighlightColor)));
            hover.Setters.Add(new Setter(ForegroundProperty, Themed("listHoverForeground", SystemColors.HighlightTextColor)));
            style.Triggers.Add(hover);
            return style;
        }
    }
}
