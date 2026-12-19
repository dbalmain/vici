int sum_until(const int *xs, int n, int stop) {
    int total = 0;
    for (int i = 0; i < n; i++) {
        if (xs[i] == stop) {
            break;
        }
        if (xs[i] < 0) {
            continue;
        }
        total += xs[i];
    }

    int j = 0;
    while (j < n) {
        total += xs[j] > 0 ? xs[j] : 0;
        j++;
    }

    int k = n;
    do {
        k--;
    } while (k > 0 && xs[k] == 0);

    return total + k;
}
