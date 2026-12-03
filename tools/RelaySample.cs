using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Reflection;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Formatters.Binary;

// Optional Windows build tool. Generates an original sample from newly created
// data and artwork. It never reads or deserializes an input theme.
public static class RelaySample {
    static Color C(string hex) { return ColorTranslator.FromHtml(hex); }

    static void Label(Graphics g, string text, string family, float size, Color color, float x, float y, bool bold = false) {
        using (var font = new Font(family, size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
        using (var brush = new SolidBrush(color)) g.DrawString(text, font, brush, x, y, StringFormat.GenericTypographic);
    }

    static Bitmap Landscape() {
        var bg = new Bitmap(1280, 720, PixelFormat.Format32bppArgb);
        var ink = C("#102524"); var cream = C("#e8edce"); var lime = C("#c8ef86");
        var muted = C("#8ea9a0"); var orange = C("#ff9461");
        using (var g = Graphics.FromImage(bg)) {
            g.Clear(ink); g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            using (var panel = new SolidBrush(C("#182e2a"))) g.FillRectangle(panel, 868, 0, 412, 720);
            using (var pen = new Pen(C("#48605a"))) {
                g.DrawLine(pen, 48, 82, 821, 82); g.DrawLine(pen, 868, 0, 868, 720);
                for (int i = 0; i <= 3; i++) g.DrawLine(pen, 915, 120 + i * 166, 1228, 120 + i * 166);
            }
            Label(g,"FIELD SYSTEMS", "Consolas", 20, lime, 48, 39, true);
            Label(g,"TOPOGRAPHIC DISPLAY  /  01","Consolas",15,muted,560,40);
            Label(g,"Alpine Relay","Segoe UI",85,cream,44,99,true);
            Label(g,"N 46.52    E 10.21", "Consolas",17,muted,50,219);
            Label(g,"SYSTEM TELEMETRY", "Consolas",22,cream,915,62,true);
            string[] names = {"PROCESSOR  /  CPU", "GRAPHICS  /  GPU", "MEMORY  /  RAM"};
            for (int i=0; i<3; i++) {
                Label(g,names[i],"Consolas",18,muted,917,144+i*166,true);
                using (var marker = new SolidBrush(i == 1 ? orange : lime)) g.FillRectangle(marker, 1212,152+i*166,10,10);
            }
            g.SetClip(new Rectangle(48,273,775,333));
            using (var grid = new Pen(C("#233c36"))) {
                for(int x=48;x<830;x+=40) g.DrawLine(grid,x,273,x,605);
                for(int y=280;y<607;y+=40) g.DrawLine(grid,48,y,824,y);
            }
            using(var sun = new SolidBrush(orange)) g.FillEllipse(sun, 588, 307, 83, 83);
            for(int k=0;k<34;k++) {
                var points=new PointF[161];
                for(int j=0;j<points.Length;j++) {
                    double t=j/160.0;
                    double shift=k*0.0038;
                    double height=122*Math.Exp(-Math.Pow((t-.37-shift)/.13,2))+
                                  84*Math.Exp(-Math.Pow((t-.57-shift)/.10,2))+
                                  43*Math.Exp(-Math.Pow((t-.86+shift)/.14,2));
                    double ribs = (Math.Sin(t*42+k*.11)*8+Math.Sin(t*69-k*.09)*4);
                    points[j]=new PointF(47+j*4.86f, (float)(494+k*4.8-height*(1-k*.010)+ribs));
                }
                using(var ridge = new Pen(k%5==0?lime:C("#78a786"),k%5==0?1.8f:1f)) g.DrawLines(ridge,points);
            }
            g.ResetClip();
            using(var border=new Pen(C("#51645a"))) g.DrawRectangle(border,48,273,775,333);
            Label(g,"RIDGELINE   /   ELEVATION MODEL","Consolas",17,muted,49,637);
            Label(g,"2408 M","Consolas",18,lime,755,637,true);
            Label(g,"SENSOR FEED    •    LIVE","Consolas",16,muted,917,649);
        }
        return bg;
    }

    static object NewRecord(Assembly client, string name) {
        return FormatterServices.GetUninitializedObject(client.GetType("UsbMonitorL."+name,true));
    }

    // Assign known serial fields directly: the official interactive constructors
    // depend on its main window and hardware manager.
    static void Field(object obj, string key, object value) {
        for (var t = obj.GetType(); t != null; t = t.BaseType) {
            const BindingFlags flags = BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.DeclaredOnly;
            var f = t.GetField("<"+key+">k__BackingField",flags) ?? t.GetField(key,flags);
            if(f != null) {f.SetValue(obj,value); return;}
        }
        throw new MissingFieldException(obj.GetType().Name,key);
    }

    static void BaseLayer(object layer,string type,string name,int x,int y) {
        Field(layer,"TypeName",type); Field(layer,"_DisplayName",name);
        Field(layer,"AcceptDataList",new List<string>()); Field(layer,"posX",x); Field(layer,"posY",y);
    }

    public static void Write(Assembly client, string file) {
        var themeType = client.GetType("UsbMonitorL.Theme",true);
        var theme = Activator.CreateInstance(themeType,new object[]{1280,720});
        var list = (IList)themeType.GetProperty("GraphList").GetValue(theme,null);
        Field(theme,"name","Alpine Relay"); Field(theme,"isLanscape",false);
        using (var bg = Landscape())
        using (var original = new Bitmap(bg))
        using (var preview = new Bitmap(bg)) {
            var image = NewRecord(client,"GraphImage");
            BaseLayer(image,"Image","Image_Alpine landscape",0,0);
            Field(image,"step",0.02); Field(image,"zoom_rate",1.0);
            Field(image,"bitmap",bg); Field(image,"O_bitmap",original);
            list.Add(image);
            var sensorNames = new[]{"CPULOAD","GPULOAD","RAMLOAD"};
            var displayNames = new[]{"Cpu Usage","Gpu Usage","Ram Usage"};
            var samples = new[]{"38","24","56"};
            using (var g = Graphics.FromImage(preview)) {
                g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
                for(int i=0;i<3;i++) {
                    var data=NewRecord(client,"M_Data");
                    Field(data,"DataName",sensorNames[i]); Field(data,"DisplayName",displayNames[i]);
                    Field(data,"ShowUnit",true); Field(data,"ValueWithUnit",samples[i]+"%");
                    Field(data,"_Value",samples[i]); Field(data,"_IsEnabled",true);
                    Field(data,"Rate",double.Parse(samples[i])/100); Field(data,"DataQueue",new Queue<string>());
                    var font=Activator.CreateInstance(client.GetType("UsbMonitorL.FontConfig",true));
                    Field(font,"name","Consolas"); Field(font,"size",47); Field(font,"isBold",true); Field(font,"color",C("#e8edce"));
                    var layer=NewRecord(client,"GraphItem");
                    BaseLayer(layer,"Data","Data--"+displayNames[i],916,182+i*166);
                    Field(layer,"fontConfig",font); Field(layer,"m_data",data); list.Add(layer);
                    Label(g,samples[i]+"%","Consolas",63,C("#e8edce"),916,182+i*166,true);
                }
            }
            Field(theme,"themePic",preview);
            using(var output=File.Create(file)) new BinaryFormatter().Serialize(output,theme);
        }
    }
}
