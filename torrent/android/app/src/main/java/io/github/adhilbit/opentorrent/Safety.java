package io.github.adhilbit.opentorrent;

import java.io.File;
import java.io.FileInputStream;

/** Checks that a finished "video" or "music" file really is one, by its first bytes. */
final class Safety {
    private Safety() { }

    /** "" if the file looks like real media (or can't be judged); otherwise why it isn't. */
    static String notMedia(File f, String name) {
        byte[] b = new byte[16];
        int n;
        try (FileInputStream in = new FileInputStream(f)) { n = in.read(b); } catch (Throwable t) { return ""; }
        if (n < 4) return "";
        if (b[0] == 'M' && b[1] == 'Z') return "it’s a Windows program.";
        if (b[0] == 0x7f && b[1] == 'E' && b[2] == 'L' && b[3] == 'F') return "it’s a Linux program.";
        if ((b[0] & 0xff) == 0xCF && (b[1] & 0xff) == 0xFA) return "it’s a Mac program.";
        if (b[0] == 'P' && b[1] == 'K' && b[2] == 3 && b[3] == 4) return "it’s a zip archive.";
        if (b[0] == 'R' && b[1] == 'a' && b[2] == 'r' && b[3] == '!') return "it’s a RAR archive.";
        if (b[0] == '7' && b[1] == 'z' && (b[2] & 0xff) == 0xBC) return "it’s a 7-Zip archive.";
        if (b[0] == 'L' && b[1] == 0 && b[2] == 0 && b[3] == 0) return "it’s a Windows shortcut.";
        if (b[0] == '#' && b[1] == '!') return "it’s a script.";
        if (b[0] == '%' && b[1] == 'P' && b[2] == 'D' && b[3] == 'F') return "it’s a PDF document.";
        if (b[0] == '<') return "it’s a web page.";
        return "";
    }
}
