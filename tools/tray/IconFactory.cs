using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

namespace ProjectYuanTray
{
    internal enum TrayHealthState
    {
        Stopped,
        StartingOrPartial,
        Healthy,
        Error
    }

    internal static class IconFactory
    {
        public static Icon CreateStatusIcon(TrayHealthState state, string rootDir)
        {
            string customIco = Path.Combine(rootDir, "tray.ico");
            if (state == TrayHealthState.Healthy && File.Exists(customIco))
            {
                try { return new Icon(customIco); }
                catch { }
            }

            Color dotColor;
            switch (state)
            {
                case TrayHealthState.Healthy:
                    dotColor = Color.FromArgb(57, 197, 187);   // #39C5BB
                    break;
                case TrayHealthState.StartingOrPartial:
                    dotColor = Color.FromArgb(245, 176, 86);   // #F5B056
                    break;
                case TrayHealthState.Error:
                    dotColor = Color.FromArgb(248, 113, 113);  // #F87171
                    break;
                default:
                    dotColor = Color.FromArgb(148, 163, 184);  // #94A3B8
                    break;
            }

            int[] sizes = new int[] { 16, 32, 48 };
            byte[][] images = new byte[sizes.Length][];
            for (int i = 0; i < sizes.Length; i++)
            {
                using (var bmp = RenderYrBitmap(sizes[i], dotColor, true))
                {
                    images[i] = BuildDibAndMask(bmp);
                }
            }

            int headerSize = 6 + 16 * sizes.Length;
            int totalSize = headerSize;
            for (int i = 0; i < images.Length; i++) totalSize += images[i].Length;

            using (var ms = new MemoryStream(totalSize))
            using (var bw = new BinaryWriter(ms))
            {
                bw.Write((ushort)0);
                bw.Write((ushort)1);
                bw.Write((ushort)sizes.Length);

                int offset = headerSize;
                for (int i = 0; i < sizes.Length; i++)
                {
                    int sz = sizes[i];
                    bw.Write((byte)(sz >= 256 ? 0 : sz));
                    bw.Write((byte)(sz >= 256 ? 0 : sz));
                    bw.Write((byte)0);
                    bw.Write((byte)0);
                    bw.Write((ushort)1);
                    bw.Write((ushort)32);
                    bw.Write((uint)images[i].Length);
                    bw.Write((uint)offset);
                    offset += images[i].Length;
                }

                for (int i = 0; i < images.Length; i++)
                {
                    bw.Write(images[i]);
                }

                bw.Flush();
                ms.Position = 0;
                using (var tmp = new Icon(ms))
                {
                    return (Icon)tmp.Clone();
                }
            }
        }

        private static Bitmap RenderYrBitmap(int size, Color dotColor, bool drawStatusDot)
        {
            var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.Clear(Color.Transparent);

                float s = (float)size / 256f;
                bool smallMode = size <= 20;
                float pad = (smallMode ? 4f : 8f) * s;
                float w = size - 2f * pad;
                float rx = (smallMode ? 48f : 52f) * s;
                float d = rx * 2f;

                using (var bgPath = new GraphicsPath())
                {
                    bgPath.AddArc(pad, pad, d, d, 180, 90);
                    bgPath.AddArc(pad + w - d, pad, d, d, 270, 90);
                    bgPath.AddArc(pad + w - d, pad + w - d, d, d, 0, 90);
                    bgPath.AddArc(pad, pad + w - d, d, d, 90, 90);
                    bgPath.CloseFigure();

                    var st = g.Save();
                    g.SetClip(bgPath);

                    using (var brDark = new SolidBrush(Color.FromArgb(255, 25, 29, 36)))
                    {
                        g.FillRectangle(brDark, 0, 0, size, size);
                    }
                    using (var brLight = new SolidBrush(Color.FromArgb(255, 37, 43, 52)))
                    {
                        g.FillPolygon(brLight, new PointF[]
                        {
                            new PointF(0, 0),
                            new PointF(size, 0),
                            new PointF(0, size)
                        });
                    }

                    if (!smallMode)
                    {
                        using (var gridPen = new Pen(Color.FromArgb(92, 54, 63, 77), Math.Max(0.8f, 1.0f * s)))
                        {
                            int[] gridPos = new int[] { 38, 68, 98, 128, 158, 188, 218 };
                            for (int i = 0; i < gridPos.Length; i++)
                            {
                                float p = gridPos[i] * s;
                                g.DrawLine(gridPen, p, 0, p, size);
                                g.DrawLine(gridPen, 0, p, size, p);
                            }
                        }
                        using (var diagPen = new Pen(Color.FromArgb(72, 54, 63, 77), Math.Max(0.8f, 1.0f * s)))
                        {
                            g.DrawLine(diagPen, 0, 0, size, size);
                            g.DrawLine(diagPen, size, 0, 0, size);
                        }
                    }
                    g.Restore(st);

                    if (!smallMode)
                    {
                        using (var borderPen = new Pen(Color.FromArgb(140, 62, 72, 86), Math.Max(0.8f, 1.5f * s)))
                        {
                            g.DrawPath(borderPen, bgPath);
                        }
                    }
                }

                // Mechanical Constructivist YR (#39C5BB)
                using (var teal = new SolidBrush(Color.FromArgb(255, 57, 197, 187)))
                {
                    PointF[] yPoly = new PointF[]
                    {
                        new PointF(42f * s, 64f * s),
                        new PointF(70f * s, 64f * s),
                        new PointF(85f * s, 96f * s),
                        new PointF(100f * s, 64f * s),
                        new PointF(128f * s, 64f * s),
                        new PointF(98f * s, 128f * s),
                        new PointF(98f * s, 192f * s),
                        new PointF(72f * s, 192f * s),
                        new PointF(72f * s, 128f * s)
                    };
                    g.FillPolygon(teal, yPoly);

                    using (var rPath = new GraphicsPath(FillMode.Alternate))
                    {
                        PointF[] rOuter = new PointF[]
                        {
                            new PointF(139f * s, 64f * s),
                            new PointF(189f * s, 64f * s),
                            new PointF(212f * s, 87f * s),
                            new PointF(212f * s, 120f * s),
                            new PointF(188f * s, 144f * s),
                            new PointF(183f * s, 144f * s),
                            new PointF(212f * s, 192f * s),
                            new PointF(182f * s, 192f * s),
                            new PointF(154f * s, 144f * s),
                            new PointF(135f * s, 144f * s),
                            new PointF(135f * s, 192f * s),
                            new PointF(109f * s, 192f * s),
                            new PointF(109f * s, 128f * s)
                        };
                        rPath.AddPolygon(rOuter);

                        PointF[] rHole = new PointF[]
                        {
                            new PointF(149f * s, 88f * s),
                            new PointF(178f * s, 88f * s),
                            new PointF(187f * s, 97f * s),
                            new PointF(187f * s, 111f * s),
                            new PointF(178f * s, 120f * s),
                            new PointF(136f * s, 120f * s)
                        };
                        rPath.AddPolygon(rHole);
                        g.FillPath(teal, rPath);
                    }
                }

                // Bottom-right status dot with dark halo ring
                if (drawStatusDot)
                {
                    float cx = 204f * s;
                    float cy = 204f * s;
                    float rHalo = 44f * s;
                    float rDot = 31f * s;
                    using (var haloBrush = new SolidBrush(Color.FromArgb(245, 19, 23, 30)))
                    using (var dotBrush = new SolidBrush(dotColor))
                    {
                        g.FillEllipse(haloBrush, cx - rHalo, cy - rHalo, rHalo * 2f, rHalo * 2f);
                        g.FillEllipse(dotBrush, cx - rDot, cy - rDot, rDot * 2f, rDot * 2f);
                    }
                }
            }
            return bmp;
        }

        private static byte[] BuildDibAndMask(Bitmap bmp)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            int xorSize = w * h * 4;
            int andStride = ((w + 31) / 32) * 4;
            int andSize = andStride * h;

            using (var ms = new MemoryStream(40 + xorSize + andSize))
            using (var bw = new BinaryWriter(ms))
            {
                bw.Write((uint)40);
                bw.Write((int)w);
                bw.Write((int)(h * 2));
                bw.Write((ushort)1);
                bw.Write((ushort)32);
                bw.Write((uint)0);
                bw.Write((uint)(xorSize + andSize));
                bw.Write((int)0);
                bw.Write((int)0);
                bw.Write((uint)0);
                bw.Write((uint)0);

                for (int y = h - 1; y >= 0; y--)
                {
                    for (int x = 0; x < w; x++)
                    {
                        Color c = bmp.GetPixel(x, y);
                        bw.Write(c.B);
                        bw.Write(c.G);
                        bw.Write(c.R);
                        bw.Write(c.A);
                    }
                }

                byte[] andRow = new byte[andStride];
                for (int y = h - 1; y >= 0; y--)
                {
                    Array.Clear(andRow, 0, andStride);
                    for (int x = 0; x < w; x++)
                    {
                        if (bmp.GetPixel(x, y).A == 0)
                        {
                            andRow[x / 8] |= (byte)(0x80 >> (x % 8));
                        }
                    }
                    bw.Write(andRow);
                }

                bw.Flush();
                return ms.ToArray();
            }
        }
    }
}
