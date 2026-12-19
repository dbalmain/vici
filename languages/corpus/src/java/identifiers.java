package com.example.orders;

// Spellings Java also uses as contextual keywords, bound as ordinary names.
public final class TokenSpellings {
    int record = 1;
    int var = 2;
    int yield = 3;
    int open = 4;
    int module = 5;
    int with = 6;
    int sealed = 7;

    int mix(int yield) {
        int record = this.record;
        var var = record + yield;
        return switch (var) {
            case 0 -> {
                yield yield;
            }
            default -> record + open + module + with + sealed;
        };
    }
}
