using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Documents;
using System.Windows.Input;

namespace Pomp.VSCode.Prompt
{
    internal sealed class MenuEntry
    {
        public string Id { get; set; } = "";
        public string Label { get; set; } = "";
        public bool Enabled { get; set; } = true;
    }

    internal sealed class MenuRequest
    {
        public List<MenuEntry> Items { get; set; } = new List<MenuEntry>();
        public Dictionary<string, string> Colors { get; set; } = new Dictionary<string, string>();
    }

    /// <summary>A context menu at the pointer for items that a VS Code menu cannot have: those are fixed in the extension's manifest.</summary>
    internal sealed class MenuWindow : PopupWindow
    {
        private readonly List<MenuEntry> items;
        private readonly Action<string> choose;
        private readonly ListBox list;

        public MenuWindow(MenuRequest request, PromptAnchor anchor, Action<string> choose) : base(request.Colors, anchor)
        {
            items = request.Items;
            this.choose = choose;
            var label = new FrameworkElementFactory(typeof(TextBlock));
            label.SetBinding(TextBlock.TextProperty, new Binding(nameof(MenuEntry.Label)));
            label.SetValue(TextBlock.TextTrimmingProperty, TextTrimming.CharacterEllipsis);
            list = new ListBox
            {
                ItemsSource = items, ItemContainerStyle = ItemStyle(), ItemTemplate = new DataTemplate { VisualTree = label },
                MinWidth = 160, MaxWidth = 480, MaxHeight = SystemParameters.WorkArea.Height * 0.8, Padding = new Thickness(0, 3, 0, 3),
                Background = Background, Foreground = Foreground, BorderThickness = new Thickness(0), FocusVisualStyle = null,
            };
            ScrollViewer.SetHorizontalScrollBarVisibility(list, ScrollBarVisibility.Disabled);
            KeyboardNavigation.SetDirectionalNavigation(list, KeyboardNavigationMode.None);
            list.MouseLeave += (_, __) => list.SelectedIndex = -1;
            PreviewKeyDown += OnKey;
            Content = list;
        }

        protected override double Gap => 0;

        protected override void TakeFocus()
        {
            base.TakeFocus();
            list.Focus();
        }

        private void OnKey(object sender, KeyEventArgs e)
        {
            switch (e.Key)
            {
                case Key.Down: Select(list.SelectedIndex + 1, 1); break;
                case Key.Up: Select(list.SelectedIndex < 0 ? items.Count - 1 : list.SelectedIndex - 1, -1); break;
                case Key.Home: Select(0, 1); break;
                case Key.End: Select(items.Count - 1, -1); break;
                case Key.Enter: case Key.Space: Choose(list.SelectedItem as MenuEntry); break;
                default: return;
            }
            e.Handled = true;
        }

        /// <summary>The next enabled item from <paramref name="index"/> on; past an end it continues at the other one.</summary>
        private void Select(int index, int step)
        {
            for (var tried = 0; tried < items.Count; tried++, index += step)
            {
                index = (index + items.Count) % items.Count;
                if (!items[index].Enabled) continue;
                list.SelectedIndex = index;
                list.ScrollIntoView(items[index]);
                return;
            }
        }

        private void Choose(MenuEntry? entry)
        {
            if (entry is not { Enabled: true }) return;
            choose(entry.Id);
            Close();
        }

        private Style ItemStyle()
        {
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(BackgroundProperty));
            border.SetValue(Border.PaddingProperty, new Thickness(12, 4, 24, 4));
            var content = new FrameworkElementFactory(typeof(ContentPresenter));
            content.SetValue(TextElement.ForegroundProperty, new TemplateBindingExtension(ForegroundProperty));
            border.AppendChild(content);
            var style = new Style(typeof(ListBoxItem));
            style.Setters.Add(new Setter(TemplateProperty, new ControlTemplate(typeof(ListBoxItem)) { VisualTree = border }));
            style.Setters.Add(new Setter(ForegroundProperty, Foreground));
            style.Setters.Add(new Setter(BackgroundProperty, Background));
            style.Setters.Add(new Setter(FocusVisualStyleProperty, null));
            style.Setters.Add(new Setter(IsEnabledProperty, new Binding(nameof(MenuEntry.Enabled))));
            style.Setters.Add(new Setter(AutomationProperties.NameProperty, new Binding(nameof(MenuEntry.Label))));
            style.Setters.Add(new EventSetter(MouseEnterEvent, new MouseEventHandler((sender, _) => ((ListBoxItem)sender).IsSelected = true)));
            style.Setters.Add(new EventSetter(PreviewMouseLeftButtonUpEvent, new MouseButtonEventHandler((sender, e) =>
            {
                e.Handled = true;
                Choose((MenuEntry)((ListBoxItem)sender).DataContext);
            })));
            var selected = new Trigger { Property = ListBoxItem.IsSelectedProperty, Value = true };
            selected.Setters.Add(new Setter(BackgroundProperty, Themed("listHover", SystemColors.HighlightColor)));
            selected.Setters.Add(new Setter(ForegroundProperty, Themed("listHoverForeground", SystemColors.HighlightTextColor)));
            style.Triggers.Add(selected);
            style.Triggers.Add(Disabled());
            return style;
        }
    }
}
