use v5.36;
use feature qw(say signatures);
no warnings 'experimental::signatures';

say "hello";
my sub helper ($n) { $n * 2 }
state $calls = 0;
$calls++;

my %h = (a => 1);
my @pairs = %h{'a'};
my @slice = @h{qw(a)};
my ($k, $v) = each %h;
delete $h{a};
my $last = $#pairs;
my @sorted = sort { $a <=> $b || $a cmp $b } (3, 1, 2);
my @rev = reverse @sorted;
my $chained = $sorted[0] lt 'z' && $sorted[1] ne 'q';
my $isa = $calls isa Some::Class;
LINE: for my $x (1 .. 5) {
    next LINE if $x == 3;
    redo LINE if 0;
}
do { say "once" } while (0);
goto END_LABEL if 0;
END_LABEL:
my $wantarray = wantarray;
my $file = __FILE__ . ':' . __LINE__;
format STDOUT =
@<<<<<< @>>>>
$k,     $v
.
write;
