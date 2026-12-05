using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;

namespace ProjectYuanTray
{
    internal static class ThemeManager
    {
        public static void ApplyTheme(ResourceDictionary res, string themeName)
        {
            bool light = string.Equals(themeName, "parchment", StringComparison.OrdinalIgnoreCase);

            // YuanRelay clean mechanical palette: Matte Charcoal (#14171D) / Clean Cool Light (#F4F6F8) + Hatsune Teal (#39C5BB)
            SetBrush(res, "BgWin", light ? "#F4F6F8" : "#14171D");
            SetBrush(res, "BgSidebar", light ? "#EBEEF2" : "#101318");
            SetBrush(res, "BgCard", light ? "#FFFFFF" : "#1B1F27");
            SetBrush(res, "BgCard2", light ? "#F0F3F6" : "#222832");
            SetBrush(res, "BgHover", light ? "#E4E9EF" : "#2A313E");
            SetBrush(res, "BgTerm", light ? "#161A20" : "#0D1015");
            SetBrush(res, "FgTerm", light ? "#DCE5EC" : "#D8E2EA");
            SetBrush(res, "BorderMain", light ? "#D8DFE6" : "#2C3340");
            SetBrush(res, "BorderSoft", light ? "#E5EBF0" : "#232934");
            SetBrush(res, "FgMain", light ? "#171C24" : "#EDF2F7");
            SetBrush(res, "FgSub", light ? "#4E5A6B" : "#9BA6B8");
            SetBrush(res, "FgMuted", light ? "#7D899B" : "#6B7689");
            SetBrush(res, "AccentGold", light ? "#189B92" : "#39C5BB");
            SetBrush(res, "AccentIndigo", light ? "#14827A" : "#2FA8A0");
            SetBrush(res, "AccentAmber", light ? "#C47B17" : "#E5A94C");

            SetBrush(res, "StatusOk", light ? "#14968D" : "#39C5BB");
            SetBrush(res, "StatusWarn", light ? "#C47B17" : "#E5A94C");
            SetBrush(res, "StatusErr", light ? "#D64545" : "#EB6B6B");
            SetBrush(res, "StatusIdle", light ? "#758194" : "#7E8A9D");

            SetBrush(res, "PillOkBg", light ? "#E3F6F4" : "#142F30");
            SetBrush(res, "PillWarnBg", light ? "#FDF2DF" : "#2E261B");
            SetBrush(res, "PillErrBg", light ? "#FCE8E8" : "#311E22");
            SetBrush(res, "PillIdleBg", light ? "#E9EDF2" : "#20252F");

            var heroGrad = new LinearGradientBrush();
            heroGrad.StartPoint = new Point(0, 0);
            heroGrad.EndPoint = new Point(1, 1);
            heroGrad.GradientStops.Add(new GradientStop(light ? ColorFromHex("#FFFFFF") : ColorFromHex("#1C222B"), 0.0));
            heroGrad.GradientStops.Add(new GradientStop(light ? ColorFromHex("#ECF7F6") : ColorFromHex("#17272A"), 1.0));
            heroGrad.Freeze();
            res["BgHero"] = heroGrad;

            // Same 176° hue as #39C5BB, tuned for crisp WCAG contrast with white button text
            var accentGrad = new LinearGradientBrush();
            accentGrad.StartPoint = new Point(0, 0);
            accentGrad.EndPoint = new Point(1, 1);
            accentGrad.GradientStops.Add(new GradientStop(light ? ColorFromHex("#22A39A") : ColorFromHex("#2BB4AB"), 0.0));
            accentGrad.GradientStops.Add(new GradientStop(light ? ColorFromHex("#16847D") : ColorFromHex("#1B8D86"), 1.0));
            accentGrad.Freeze();
            res["YuanGrad"] = accentGrad;
        }

        private static void SetBrush(ResourceDictionary res, string key, string hex)
        {
            var b = new SolidColorBrush(ColorFromHex(hex));
            b.Freeze();
            res[key] = b;
        }

        public static Color ColorFromHex(string hex)
        {
            return (Color)ColorConverter.ConvertFromString(hex);
        }

        public static UIElement CreateFourPointStarVisual(double size, Brush dotBrush)
        {
            var grid = new Grid { Width = size, Height = size };

            var canvas = new Canvas { Width = 256, Height = 256 };

            // Clipped diagonal two-tone charcoal rounded square + optional CAD grid
            var bgCanvas = new Canvas
            {
                Width = 256,
                Height = 256,
                Clip = new RectangleGeometry(new Rect(8, 8, 240, 240), 52, 52)
            };
            bgCanvas.Children.Add(new Rectangle
            {
                Width = 256,
                Height = 256,
                Fill = new SolidColorBrush(ColorFromHex("#191D24"))
            });
            bgCanvas.Children.Add(new System.Windows.Shapes.Path
            {
                Data = Geometry.Parse("M 0,0 L 256,0 L 0,256 Z"),
                Fill = new SolidColorBrush(ColorFromHex("#252B34"))
            });

            if (size >= 24)
            {
                var gridBrush = new SolidColorBrush(Color.FromArgb(92, 54, 63, 77));
                double[] pos = new double[] { 38, 68, 98, 128, 158, 188, 218 };
                for (int i = 0; i < pos.Length; i++)
                {
                    bgCanvas.Children.Add(new Line { X1 = pos[i], Y1 = 0, X2 = pos[i], Y2 = 256, Stroke = gridBrush, StrokeThickness = 1.4 });
                    bgCanvas.Children.Add(new Line { X1 = 0, Y1 = pos[i], X2 = 256, Y2 = pos[i], Stroke = gridBrush, StrokeThickness = 1.4 });
                }
                var diagBrush = new SolidColorBrush(Color.FromArgb(72, 54, 63, 77));
                bgCanvas.Children.Add(new Line { X1 = 0, Y1 = 0, X2 = 256, Y2 = 256, Stroke = diagBrush, StrokeThickness = 1.4 });
                bgCanvas.Children.Add(new Line { X1 = 256, Y1 = 0, X2 = 0, Y2 = 256, Stroke = diagBrush, StrokeThickness = 1.4 });
            }
            canvas.Children.Add(bgCanvas);

            var borderRect = new Rectangle
            {
                Width = 238.5,
                Height = 238.5,
                RadiusX = 51.25,
                RadiusY = 51.25,
                Stroke = new SolidColorBrush(Color.FromArgb(145, 62, 72, 86)),
                StrokeThickness = 2.0,
                Fill = Brushes.Transparent
            };
            Canvas.SetLeft(borderRect, 8.75);
            Canvas.SetTop(borderRect, 8.75);
            canvas.Children.Add(borderRect);

            var tealBrush = new SolidColorBrush(ColorFromHex("#39C5BB"));
            canvas.Children.Add(new System.Windows.Shapes.Path
            {
                Data = Geometry.Parse("M 42,64 L 70,64 L 85,96 L 100,64 L 128,64 L 98,128 L 98,192 L 72,192 L 72,128 Z"),
                Fill = tealBrush
            });
            canvas.Children.Add(new System.Windows.Shapes.Path
            {
                Data = Geometry.Parse("F0 M 139,64 L 189,64 L 212,87 L 212,120 L 188,144 L 183,144 L 212,192 L 182,192 L 154,144 L 135,144 L 135,192 L 109,192 L 109,128 Z M 149,88 L 178,88 L 187,97 L 187,111 L 178,120 L 136,120 Z"),
                Fill = tealBrush
            });

            if (dotBrush != null)
            {
                var halo = new Ellipse
                {
                    Width = 84,
                    Height = 84,
                    Fill = new SolidColorBrush(ColorFromHex("#13171E"))
                };
                Canvas.SetLeft(halo, 162);
                Canvas.SetTop(halo, 162);
                var dot = new Ellipse
                {
                    Width = 58,
                    Height = 58,
                    Fill = dotBrush
                };
                Canvas.SetLeft(dot, 175);
                Canvas.SetTop(dot, 175);
                canvas.Children.Add(halo);
                canvas.Children.Add(dot);
            }

            var vb = new Viewbox { Child = canvas, Stretch = Stretch.Uniform };
            grid.Children.Add(vb);
            return grid;
        }
    }
}
