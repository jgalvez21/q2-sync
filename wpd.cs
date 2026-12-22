// Android phones on Windows (MTP), for android.js: a small program that PowerShell compiles and runs. It reads one
// command per line from its input and answers in lines, both UTF-8 with tabs between fields; every answer ends with
// OK or ERR. The interfaces are Windows Portable Devices' (PortableDeviceApi.h): the order of their methods is what
// counts, and test/wpd-check.js compares it with Microsoft's headers.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace Q2 {
  [StructLayout(LayoutKind.Sequential, Pack = 4)] public struct Key { public Guid id; public uint pid; public Key(string g, uint p) { id = new Guid(g); pid = p; } }
  [StructLayout(LayoutKind.Explicit, Size = 24)] public struct Variant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr ptr; [FieldOffset(8)] public double date; }

  [ComImport, Guid("A1567595-4C2F-4574-A6FA-ECEF917B9A40"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceManager {
    void GetDevices([In, Out, MarshalAs(UnmanagedType.LPArray)] IntPtr[] ids, ref uint count);
    void RefreshDeviceList();
    [PreserveSig] int GetDeviceFriendlyName([MarshalAs(UnmanagedType.LPWStr)] string id, [In, Out, MarshalAs(UnmanagedType.LPArray)] ushort[] name, ref uint length);
    [PreserveSig] int GetDeviceDescription([MarshalAs(UnmanagedType.LPWStr)] string id, [In, Out, MarshalAs(UnmanagedType.LPArray)] ushort[] name, ref uint length);
  }
  [ComImport, Guid("625E2DF8-6392-4CF0-9AD1-3CFA5F17775C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDevice {
    void Open([MarshalAs(UnmanagedType.LPWStr)] string id, IPortableDeviceValues client);
    void SendCommand(uint flags, IPortableDeviceValues parameters, out IPortableDeviceValues results);
    void Content(out IPortableDeviceContent content);
    void Capabilities(out IntPtr capabilities);
    void Cancel();
    void Close();
  }
  [ComImport, Guid("6A96ED84-7C73-4480-9938-BF5AF477D426"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceContent {
    void EnumObjects(uint flags, [MarshalAs(UnmanagedType.LPWStr)] string parent, IPortableDeviceValues filter, out IEnumPortableDeviceObjectIDs ids);
    void Properties(out IPortableDeviceProperties properties);
    void Transfer(out IPortableDeviceResources resources);
    void CreateObjectWithPropertiesOnly(IPortableDeviceValues values, [MarshalAs(UnmanagedType.LPWStr)] out string id);
    void CreateObjectWithPropertiesAndData(IPortableDeviceValues values, out IPortableDeviceDataStream data, ref uint bufferSize, IntPtr cookie);
    void Delete(uint options, IPortableDevicePropVariantCollection ids, IntPtr results);
  }
  [ComImport, Guid("7F6D695C-03DF-4439-A809-59266BEEE3A6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceProperties {
    void GetSupportedProperties([MarshalAs(UnmanagedType.LPWStr)] string id, out IPortableDeviceKeyCollection keys);
    void GetPropertyAttributes([MarshalAs(UnmanagedType.LPWStr)] string id, ref Key key, out IPortableDeviceValues attributes);
    void GetValues([MarshalAs(UnmanagedType.LPWStr)] string id, IPortableDeviceKeyCollection keys, out IPortableDeviceValues values);
    void SetValues([MarshalAs(UnmanagedType.LPWStr)] string id, IPortableDeviceValues values, out IPortableDeviceValues results);
  }
  [ComImport, Guid("FD8878AC-D841-4D17-891C-E6829CDB6934"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceResources {
    void GetSupportedResources([MarshalAs(UnmanagedType.LPWStr)] string id, out IPortableDeviceKeyCollection keys);
    void GetResourceAttributes([MarshalAs(UnmanagedType.LPWStr)] string id, ref Key key, out IPortableDeviceValues attributes);
    void GetStream([MarshalAs(UnmanagedType.LPWStr)] string id, ref Key key, uint mode, ref uint bufferSize, out System.Runtime.InteropServices.ComTypes.IStream data);
  }
  [ComImport, Guid("10ECE955-CF41-4728-BFA0-41EEDF1BBF19"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IEnumPortableDeviceObjectIDs {
    [PreserveSig] int Next(uint count, [In, Out, MarshalAs(UnmanagedType.LPArray)] IntPtr[] ids, ref uint fetched);
  }
  [ComImport, Guid("6848F6F2-3155-4F86-B6F5-263EEEAB3143"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceValues {
    void GetCount(ref uint count);
    void GetAt(uint index, ref Key key, ref Variant value);
    void SetValue(ref Key key, ref Variant value);
    [PreserveSig] int GetValue(ref Key key, out Variant value);
    void SetStringValue(ref Key key, [MarshalAs(UnmanagedType.LPWStr)] string value);
    [PreserveSig] int GetStringValue(ref Key key, [MarshalAs(UnmanagedType.LPWStr)] out string value);
    void SetUnsignedIntegerValue(ref Key key, uint value);
    [PreserveSig] int GetUnsignedIntegerValue(ref Key key, out uint value);
    void SetSignedIntegerValue(ref Key key, int value);
    [PreserveSig] int GetSignedIntegerValue(ref Key key, out int value);
    void SetUnsignedLargeIntegerValue(ref Key key, ulong value);
    [PreserveSig] int GetUnsignedLargeIntegerValue(ref Key key, out ulong value);
    void SetSignedLargeIntegerValue(ref Key key, long value);
    [PreserveSig] int GetSignedLargeIntegerValue(ref Key key, out long value);
    void SetFloatValue(ref Key key, float value);
    [PreserveSig] int GetFloatValue(ref Key key, out float value);
    void SetErrorValue(ref Key key, int value);
    [PreserveSig] int GetErrorValue(ref Key key, out int value);
    void SetKeyValue(ref Key key, ref Key value);
    [PreserveSig] int GetKeyValue(ref Key key, out Key value);
    void SetBoolValue(ref Key key, int value);
    [PreserveSig] int GetBoolValue(ref Key key, out int value);
    void SetIUnknownValue(ref Key key, IntPtr value);
    [PreserveSig] int GetIUnknownValue(ref Key key, out IntPtr value);
    void SetGuidValue(ref Key key, ref Guid value);
    [PreserveSig] int GetGuidValue(ref Key key, out Guid value);
  }
  [ComImport, Guid("DADA2357-E0AD-492E-98DB-DD61C53BA353"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceKeyCollection {
    void GetCount(ref uint count);
    void GetAt(uint index, ref Key key);
    void Add(ref Key key);
  }
  [ComImport, Guid("89B2E422-4F1B-4316-BCEF-A44AFEA83EB3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDevicePropVariantCollection {
    void GetCount(ref uint count);
    void GetAt(uint index, ref Variant value);
    void Add(ref Variant value);
  }
  // IStream's methods, then its own
  [ComImport, Guid("88E04DB3-1012-4D64-9996-F703A950D3F4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPortableDeviceDataStream {
    void Read(IntPtr data, uint count, out uint read);
    void Write([In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] byte[] data, uint count, out uint written);
    void Seek(long move, uint origin, IntPtr position);
    void SetSize(ulong size);
    void CopyTo(IntPtr stream, ulong count, IntPtr read, IntPtr written);
    void Commit(uint flags);
    void Revert();
    void LockRegion(ulong offset, ulong count, uint type);
    void UnlockRegion(ulong offset, ulong count, uint type);
    void Stat(IntPtr stat, uint flag);
    void Clone(out IntPtr stream);
    void GetObjectID([MarshalAs(UnmanagedType.LPWStr)] out string id);
    void Cancel();
  }

  public static class Wpd {
    const string OBJECT = "EF6B490D-5CD8-437A-AFFC-DA8B60EE4A3C", STORAGE = "01A3057A-74D6-4E80-BEA7-DC4C212CE50A", CLIENT = "204D9F0C-2292-4080-9F42-40664E70F859";
    static Key WPD_OBJECT_PARENT_ID = new Key(OBJECT, 3), WPD_OBJECT_NAME = new Key(OBJECT, 4), WPD_OBJECT_FORMAT = new Key(OBJECT, 6), WPD_OBJECT_CONTENT_TYPE = new Key(OBJECT, 7),
      WPD_OBJECT_SIZE = new Key(OBJECT, 11), WPD_OBJECT_ORIGINAL_FILE_NAME = new Key(OBJECT, 12), WPD_OBJECT_DATE_MODIFIED = new Key(OBJECT, 19),
      WPD_STORAGE_CAPACITY = new Key(STORAGE, 4), WPD_STORAGE_FREE_SPACE_IN_BYTES = new Key(STORAGE, 5),
      WPD_CLIENT_NAME = new Key(CLIENT, 2), WPD_CLIENT_MAJOR_VERSION = new Key(CLIENT, 3), WPD_CLIENT_MINOR_VERSION = new Key(CLIENT, 4), WPD_CLIENT_REVISION = new Key(CLIENT, 5),
      WPD_RESOURCE_DEFAULT = new Key("E81E79BE-34F0-41BF-B53F-F1A06AE87842", 0);
    static Guid WPD_CONTENT_TYPE_FOLDER = new Guid("27E2E392-A111-48E0-AB0C-E17705A05F85"), WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT = new Guid("99ED0160-17FF-4C44-9D98-1D7A6F941921"),
      WPD_CONTENT_TYPE_GENERIC_FILE = new Guid("0085E0A6-8D34-45D7-BC5C-447E59C73D48"),
      WPD_OBJECT_FORMAT_PROPERTIES_ONLY = new Guid("30010000-AE6C-4804-98BA-C57B46965FE7"), WPD_OBJECT_FORMAT_UNSPECIFIED = new Guid("30000000-AE6C-4804-98BA-C57B46965FE7");
    const string PortableDeviceManager = "0AF10CEC-2ECD-4B92-9581-34F6AE0637F3", PortableDeviceFTM = "F7C0039A-4762-488A-B4B3-760EF9A1BA9B", PortableDeviceValues = "0C15D503-D017-47CE-9016-7B3F978721CC",
      PortableDeviceKeyCollection = "DE2D022D-2480-43BE-97F0-D1FA2CF98F4F", PortableDevicePropVariantCollection = "08A99E2F-6D6D-4B80-AF5A-BAF2BCBE4CB9";

    static object Make(string clsid) { return Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(clsid))); }
    static IPortableDeviceValues Values() { return (IPortableDeviceValues)Make(PortableDeviceValues); }
    static Stream input; static StreamWriter output;
    static IPortableDeviceManager manager; static IPortableDevice device; static IPortableDeviceContent content; static IPortableDeviceProperties properties; static IPortableDeviceKeyCollection keys;

    static void Say(params object[] fields) {
      for (int i = 0; i < fields.Length; i++) { if (i > 0) output.Write('\t'); output.Write(Convert.ToString(fields[i], System.Globalization.CultureInfo.InvariantCulture).Replace('\t', ' ').Replace('\n', ' ').Replace('\r', ' ')); }
      output.Write('\n');
    }
    static string ReadCommand() {
      var line = new List<byte>();
      for (int b; (b = input.ReadByte()) != '\n';) { if (b < 0) return null; line.Add((byte)b); }
      return Encoding.UTF8.GetString(line.ToArray());
    }

    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buffer, uint size, IntPtr read, out uint available, IntPtr left);
    // While a song is being written, any new line on the input means stop.
    static bool Stopped() { uint n; return PeekNamedPipe(GetStdHandle(-10), IntPtr.Zero, 0, IntPtr.Zero, out n, IntPtr.Zero) && n > 0; }

    static void Devices() {
      manager.RefreshDeviceList();
      uint n = 0;
      manager.GetDevices(null, ref n);
      if (n == 0) return;
      var ids = new IntPtr[n];
      manager.GetDevices(ids, ref n);
      for (int i = 0; i < n; i++) {
        string id = Marshal.PtrToStringUni(ids[i]);
        Marshal.FreeCoTaskMem(ids[i]);
        var name = new ushort[256]; uint length = 256;
        if (manager.GetDeviceFriendlyName(id, name, ref length) != 0) { length = 256; if (manager.GetDeviceDescription(id, name, ref length) != 0) length = 1; }
        Say("V", id, new string(Array.ConvertAll(name, c => (char)c), 0, (int)Math.Max(length, 1) - 1).TrimEnd('\0'));
      }
    }
    static void Open(string id) {
      Close();
      var client = Values();
      client.SetStringValue(ref WPD_CLIENT_NAME, "Q2 Sync"); client.SetUnsignedIntegerValue(ref WPD_CLIENT_MAJOR_VERSION, 1);
      client.SetUnsignedIntegerValue(ref WPD_CLIENT_MINOR_VERSION, 0); client.SetUnsignedIntegerValue(ref WPD_CLIENT_REVISION, 0);
      device = (IPortableDevice)Make(PortableDeviceFTM);
      device.Open(id, client);
      device.Content(out content);
      content.Properties(out properties);
    }
    static void Close() { if (device != null) { try { device.Close(); } catch { } } device = null; content = null; properties = null; }

    static void List(string parent) {
      IEnumPortableDeviceObjectIDs all;
      content.EnumObjects(0, parent, null, out all);
      var ids = new IntPtr[64];
      for (;;) {
        uint n = 0;
        int hr = all.Next(64, ids, ref n);
        if (hr < 0) Marshal.ThrowExceptionForHR(hr);
        for (int i = 0; i < n; i++) { string id = Marshal.PtrToStringUni(ids[i]); Marshal.FreeCoTaskMem(ids[i]); Describe(id); }
        if (hr != 0 || n == 0) return;
      }
    }
    // F, id, d (folder), f (file) or s (storage), size, modified (ms), free, name
    static void Describe(string id) {
      IPortableDeviceValues v;
      properties.GetValues(id, keys, out v);
      Guid type; string name; ulong size, free; Variant date; double ms = 0; string kind = "f";
      if (v.GetGuidValue(ref WPD_OBJECT_CONTENT_TYPE, out type) != 0) type = Guid.Empty;
      if (type == WPD_CONTENT_TYPE_FOLDER) kind = "d";
      if (type == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT) kind = "s";
      if (kind == "s" || v.GetStringValue(ref WPD_OBJECT_ORIGINAL_FILE_NAME, out name) != 0 || String.IsNullOrEmpty(name)) { if (v.GetStringValue(ref WPD_OBJECT_NAME, out name) != 0) name = ""; }
      if (kind == "s") {
        if (v.GetUnsignedLargeIntegerValue(ref WPD_STORAGE_CAPACITY, out size) != 0) return;      // the phone's other "functions"
        if (v.GetUnsignedLargeIntegerValue(ref WPD_STORAGE_FREE_SPACE_IN_BYTES, out free) != 0) free = 0;
      } else { free = 0; if (v.GetUnsignedLargeIntegerValue(ref WPD_OBJECT_SIZE, out size) != 0) size = 0; }
      if (v.GetValue(ref WPD_OBJECT_DATE_MODIFIED, out date) == 0 && date.vt == 7) ms = (DateTime.FromOADate(date.date).ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
      Say("F", id, kind, size, Math.Round(ms), free, name);
    }
    static IPortableDeviceValues NewObject(string parent, string name, Guid type, Guid format) {
      var v = Values();
      v.SetStringValue(ref WPD_OBJECT_PARENT_ID, parent); v.SetStringValue(ref WPD_OBJECT_NAME, name); v.SetStringValue(ref WPD_OBJECT_ORIGINAL_FILE_NAME, name);
      v.SetGuidValue(ref WPD_OBJECT_CONTENT_TYPE, ref type); v.SetGuidValue(ref WPD_OBJECT_FORMAT, ref format);
      return v;
    }
    static void MakeFolder(string parent, string name) {
      string id;
      content.CreateObjectWithPropertiesOnly(NewObject(parent, name, WPD_CONTENT_TYPE_FOLDER, WPD_OBJECT_FORMAT_PROPERTIES_ONLY), out id);
      Say("I", id);
    }
    static void Put(string parent, string name, string path) {
      using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1 << 16)) {
        var v = NewObject(parent, name, WPD_CONTENT_TYPE_GENERIC_FILE, WPD_OBJECT_FORMAT_UNSPECIFIED);
        v.SetUnsignedLargeIntegerValue(ref WPD_OBJECT_SIZE, (ulong)file.Length);
        IPortableDeviceDataStream data; uint best = 0;
        content.CreateObjectWithPropertiesAndData(v, out data, ref best, IntPtr.Zero);
        try {
          var buffer = new byte[Math.Max(best, 1 << 18)];
          for (int n; (n = file.Read(buffer, 0, buffer.Length)) > 0;) {
            if (Stopped()) { data.Cancel(); throw new OperationCanceledException("Stopped"); }
            uint written;
            data.Write(buffer, (uint)n, out written);
            if (written != n) throw new IOException("The phone stopped taking the file.");
            Say("P", n);
            output.Flush();
          }
          data.Commit(0);
          string id;
          data.GetObjectID(out id);
          Say("I", id);
        } finally { Marshal.ReleaseComObject(data); }
      }
    }
    static void Get(string id, string path) {
      IPortableDeviceResources resources; System.Runtime.InteropServices.ComTypes.IStream data; uint best = 0;
      content.Transfer(out resources);
      resources.GetStream(id, ref WPD_RESOURCE_DEFAULT, 0, ref best, out data);
      IntPtr count = Marshal.AllocCoTaskMem(4);
      try {
        using (var file = File.Create(path)) {
          var buffer = new byte[Math.Max(best, 1 << 16)];
          for (;;) { data.Read(buffer, buffer.Length, count); int n = Marshal.ReadInt32(count); if (n == 0) break; file.Write(buffer, 0, n); }
        }
      } finally { Marshal.FreeCoTaskMem(count); Marshal.ReleaseComObject(data); }
    }
    static void Rename(string id, string name) {
      var v = Values(); IPortableDeviceValues results; int error;
      v.SetStringValue(ref WPD_OBJECT_ORIGINAL_FILE_NAME, name);
      properties.SetValues(id, v, out results);
      if (results != null && results.GetErrorValue(ref WPD_OBJECT_ORIGINAL_FILE_NAME, out error) == 0 && error < 0) Marshal.ThrowExceptionForHR(error);
    }
    static void Delete(string id) {
      var ids = (IPortableDevicePropVariantCollection)Make(PortableDevicePropVariantCollection);
      var v = new Variant(); v.vt = 31; v.ptr = Marshal.StringToCoTaskMemUni(id);
      try { ids.Add(ref v); content.Delete(0, ids, IntPtr.Zero); } finally { Marshal.FreeCoTaskMem(v.ptr); }
    }
    // Checks, without a phone, that values come back from Windows as they were given.
    static void Test() {
      var v = Values(); string s; ulong n; Guid g; uint count = 0;
      v.SetStringValue(ref WPD_OBJECT_NAME, "Bj\u00f6rk"); v.SetUnsignedLargeIntegerValue(ref WPD_OBJECT_SIZE, 5000000000); v.SetGuidValue(ref WPD_OBJECT_CONTENT_TYPE, ref WPD_CONTENT_TYPE_FOLDER);
      v.GetStringValue(ref WPD_OBJECT_NAME, out s); v.GetUnsignedLargeIntegerValue(ref WPD_OBJECT_SIZE, out n); v.GetGuidValue(ref WPD_OBJECT_CONTENT_TYPE, out g); v.GetCount(ref count);
      var ids = (IPortableDevicePropVariantCollection)Make(PortableDevicePropVariantCollection); var x = new Variant(); x.vt = 31; x.ptr = Marshal.StringToCoTaskMemUni("o1"); ids.Add(ref x); uint added = 0; ids.GetCount(ref added);
      uint wanted = 0; keys.GetCount(ref wanted);
      Say("T", s, n, g == WPD_CONTENT_TYPE_FOLDER, count, added, wanted, Make(PortableDeviceFTM) is IPortableDevice);
    }

    public static void Run() {
      input = Console.OpenStandardInput();
      output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
      manager = (IPortableDeviceManager)Make(PortableDeviceManager);
      keys = (IPortableDeviceKeyCollection)Make(PortableDeviceKeyCollection);
      foreach (var k in new[] { WPD_OBJECT_CONTENT_TYPE, WPD_OBJECT_NAME, WPD_OBJECT_ORIGINAL_FILE_NAME, WPD_OBJECT_SIZE, WPD_OBJECT_DATE_MODIFIED, WPD_STORAGE_CAPACITY, WPD_STORAGE_FREE_SPACE_IN_BYTES }) { var key = k; keys.Add(ref key); }
      for (string line; (line = ReadCommand()) != null;) {
        var a = line.Split('\t');
        try {
          switch (a[0]) {
            case "devices": Devices(); break;
            case "open": Open(a[1]); break;
            case "list": List(a[1]); break;
            case "mkdir": MakeFolder(a[1], a[2]); break;
            case "put": Put(a[1], a[2], a[3]); break;
            case "get": Get(a[1], a[2]); break;
            case "rename": Rename(a[1], a[2]); break;
            case "delete": Delete(a[1]); break;
            case "test": Test(); break;
            case "stop": continue;      // the song had already finished
          }
          Say("OK");
        } catch (Exception e) { Say("ERR", "0x" + Marshal.GetHRForException(e).ToString("X8"), e.Message); }
        output.Flush();
      }
      Close();
    }
  }
}
