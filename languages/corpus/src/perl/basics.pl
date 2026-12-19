#!/usr/bin/env perl
use strict;
use warnings;
use List::Util qw(sum max);

# Scalars, arrays and hashes.
my $name = "world";
my @items = (1, 2, 3);
my %ages = (alice => 30, bob => 25);
our $VERSION = '1.02';

print "Hello, $name!\n";
printf("%d items, total %d\n", scalar(@items), sum(@items));

for my $item (@items) {
    next if $item == 2;
    print "item: $item\n";
}

foreach my $key (sort keys %ages) {
    print "$key is $ages{$key}\n";
}

my $i = 0;
while ($i < 3) {
    $i++;
}
until ($i <= 0) { $i-- }

unless (exists $ages{carol}) {
    warn "no carol\n";
}

my $max = max(@items) // 0;
my $label = $max > 2 ? 'big' : 'small';
my @doubled = map { $_ * 2 } grep { $_ % 2 } @items;
my $ref = \@items;
my $count = @$ref;
my $first = $ref->[0];
my $hashref = { one => 1, two => [2, 2] };
my $two = $hashref->{two}[1];
my ($x, $y) = (10, 20);
($x, $y) = ($y, $x);
$x .= "suffix";
$y **= 2;
my $joined = join(", ", @items) . "\n";
die "impossible" unless defined $joined;
local $_ = "topic";
last if 0;
exit 0;
