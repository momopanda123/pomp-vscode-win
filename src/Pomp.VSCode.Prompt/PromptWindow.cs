using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;

namespace Pomp.VSCode.Prompt
{
    /// <summary>A borderless window in the colors of the VS Code theme, owned by the VS Code window and placed at the anchor.</summary>
    internal abstract class PromptWindow : Window
    {
        private readonly Dictionary<string, string> colors;

        protected PromptWindow(Dictionary<string, string> colors, PromptAnchor anchor)
        {
            this.colors = colors;
            WindowStyle = WindowStyle.None;
            SizeToContent = SizeToContent.WidthAndHeight;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            WindowStartupLocation = WindowStartupLocation.Manual;
            UseLayoutRounding = true;
            FontFamily = SystemFonts.MessageFontFamily;
            Background = Themed("background", SystemColors.WindowColor);
            Foreground = Themed("foreground", SystemColors.WindowTextColor);
            BorderBrush = Themed("border", SystemColors.ActiveBorderColor);
            BorderThickness = new Thickness(1);
            new WindowInteropHelper(this).Owner = anchor.Owner;
            Loaded += (_, __) =>
            {
                anchor.Position(new WindowInteropHelper(this).Handle, Gap * VisualTreeHelper.GetDpi(this).DpiScaleY);
                TakeFocus();
            };
        }

        /// <summary>The space between the anchor and the window.</summary>
        protected virtual double Gap => 4;

        protected virtual void TakeFocus()
        {
            PromptAnchor.TakeKeyboard(new WindowInteropHelper(this).Handle);
            Activate();
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

        protected override void OnSourceInitialized(EventArgs e)
        {
            base.OnSourceInitialized(e);
            // DWMWA_BORDER_COLOR (Windows 11; older Windows returns an error, which is fine): a COLORREF, 0x00BBGGRR.
            var color = ((SolidColorBrush)BorderBrush).Color;
            var border = color.R | (color.G << 8) | (color.B << 16);
            DwmSetWindowAttribute(new WindowInteropHelper(this).Handle, 34, ref border, sizeof(int));
        }

        protected SolidColorBrush Themed(string role, Color fallback) =>
            Frozen(colors.TryGetValue(role, out var value) ? (Color)ColorConverter.ConvertFromString(value) : fallback);

        protected static SolidColorBrush Frozen(Color color)
        {
            var brush = new SolidColorBrush(color);
            brush.Freeze();
            return brush;
        }

        protected Style ButtonStyle(Thickness padding)
        {
            var border = new FrameworkElementFactory(typeof(Border), "border");
            border.SetValue(Border.BackgroundProperty, Themed("button", SystemColors.ControlColor));
            border.SetValue(Border.BorderBrushProperty, Themed("buttonBorder", SystemColors.ActiveBorderColor));
            border.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(2));
            border.SetValue(Border.PaddingProperty, padding);
            var content = new FrameworkElementFactory(typeof(ContentPresenter));
            content.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
            content.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(content);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            void Trigger(DependencyProperty property, object value, DependencyProperty target, Brush brush)
            {
                var trigger = new Trigger { Property = property, Value = value };
                trigger.Setters.Add(new Setter(target, brush, "border"));
                template.Triggers.Add(trigger);
            }
            var focus = Themed("focus", SystemColors.HighlightColor);
            Trigger(TagProperty, "primary", Border.BorderBrushProperty, focus);
            Trigger(IsMouseOverProperty, true, Border.BackgroundProperty, Themed("buttonHover", SystemColors.ControlLightColor));
            Trigger(IsKeyboardFocusedProperty, true, Border.BorderBrushProperty, focus);
            // The page's theme has no pressed color. A tint of the focus color keeps the text readable in light and dark themes.
            var tint = focus.Color;
            tint.A = 0x60;
            Trigger(Button.IsPressedProperty, true, Border.BackgroundProperty, Frozen(tint));
            var style = new Style(typeof(Button));
            style.Setters.Add(new Setter(ForegroundProperty, Themed("buttonForeground", SystemColors.ControlTextColor)));
            style.Setters.Add(new Setter(TemplateProperty, template));
            style.Setters.Add(new Setter(FocusVisualStyleProperty, null));
            style.Triggers.Add(Disabled());
            return style;
        }

        protected static Trigger Disabled()
        {
            var disabled = new Trigger { Property = IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(OpacityProperty, 0.45));
            return disabled;
        }
    }

    /// <summary>Closes on Esc and as soon as another window becomes active, like a context menu.</summary>
    internal abstract class PopupWindow : PromptWindow
    {
        private bool closing;

        protected PopupWindow(Dictionary<string, string> colors, PromptAnchor anchor) : base(colors, anchor)
        {
            Closing += (_, __) => closing = true;
            // Closing the active window deactivates it, too.
            Deactivated += (_, __) => { if (!closing) Close(); };
            PreviewKeyDown += (_, e) =>
            {
                if (e.Key != Key.Escape) return;
                e.Handled = true;
                Close();
            };
        }
    }
}
