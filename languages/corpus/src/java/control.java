package com.example.orders;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.List;

public final class LogReader {
    public List<String> read(String raw, String... extra) throws IOException {
        List<String> lines = new ArrayList<>();
        try (var in = new BufferedReader(new StringReader(raw))) {
            String line;
            while ((line = in.readLine()) != null) {
                lines.add(line);
            }
        } catch (IOException | IllegalStateException ex) {
            throw ex;
        }
        synchronized (lines) {
            search:
            for (int i = 0; i < extra.length; i++) {
                if (extra[i].isEmpty()) {
                    continue search;
                }
                lines.add(extra[i]);
                break search;
            }
        }
        String[] copy = lines.toArray(new String[0]);
        int[][] index = new int[copy.length][1];
        for (int row = 0; row < copy.length; row++) {
            index[row][0] = copy[row].length();
        }
        return lines;
    }
}
